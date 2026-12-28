/*
 * routerflip firmware for ESP32-S3.
 *
 * Joins the Wi-Fi network named over USB, pings the router 100 times a second and sends the size of the L-LTF
 * channel estimate of every frame the router sends to this board. The network name and password are kept in RAM
 * only. No address or network name is ever sent back.
 *
 * Works on either USB port of a development board: commands are read from both, and records go to the port that
 * sent the last command.
 *
 * Computer to board, one command per line
 *   WHO                                  asks for a HELLO line
 *   WIFI <country> <ssid> <password>     starts a measurement; name and password in base64, "-" for no password
 *   STOP                                 leaves the network and wipes the name and password
 * Board to computer
 *   HELLO,routerflip,<version>
 *   CONN,<channel>,<secondary channel>
 *   DISC,<ESP-IDF reason code>
 *   IP
 *   STAT,<frames>,<records dropped>,<pings sent>,<rssi>
 *   C,<n>,<t_us>,<retry>,<sequence number>,<secondary channel>,<first word invalid>,<64 amplitudes, base64>
 *       amplitudes: uint8, buffer order, scaled so that the largest is 255; 0 only where the estimate is 0
 */
#include <inttypes.h>
#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>

#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

#include "driver/uart.h"
#include "driver/usb_serial_jtag.h"
#include "esp_event.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "nvs_flash.h"

#include "lwip/inet_chksum.h"
#include "lwip/prot/icmp.h"
#include "lwip/sockets.h"
#include "mbedtls/base64.h"

#define VERSION "0.1.0"
#define BAUD 921600
#define PING_MS 10
#define PING_BYTES 16
#define PING_ID 0x5C51
#define NSUB 64
#define LINE_MAX_LEN 256

enum { PORT_UART, PORT_USB };

typedef struct {
    uint32_t n, t_us;
    uint8_t retry, sch, fwi;
    int16_t sn;
    int8_t buf[2 * NSUB];
} rec_t;

static SemaphoreHandle_t s_out;
static QueueHandle_t s_q;
static volatile int s_port = PORT_UART;
static volatile bool s_want, s_peer_ok, s_ip;
static volatile uint32_t s_gw, s_frames, s_drop, s_ping;
static uint8_t s_self[6], s_peer[6];

static void say(const char *fmt, ...)
{
    char b[LINE_MAX_LEN];
    va_list ap;
    va_start(ap, fmt);
    int n = vsnprintf(b, sizeof(b), fmt, ap);
    va_end(ap);
    if (n <= 0 || n >= (int)sizeof(b)) {
        return;
    }
    xSemaphoreTake(s_out, portMAX_DELAY);
    if (s_port == PORT_USB) {
        usb_serial_jtag_write_bytes(b, n, pdMS_TO_TICKS(100));
    } else {
        uart_write_bytes(UART_NUM_0, b, n);
    }
    xSemaphoreGive(s_out);
}

/* ---- channel estimates ---- */

static void csi_cb(void *ctx, wifi_csi_info_t *info)
{
    (void)ctx;
    if (!info || !info->buf || !s_ip || !s_peer_ok || info->len < 2 * NSUB) {
        return;
    }
    if (memcmp(info->mac, s_peer, 6) != 0 || memcmp(info->dmac, s_self, 6) != 0) {
        return;
    }
    rec_t r = {.n = ++s_frames, .t_us = info->rx_ctrl.timestamp, .sch = info->rx_ctrl.secondary_channel,
               .fwi = info->first_word_invalid, .sn = -1};
    if (info->hdr) {
        r.retry = (info->hdr[1] >> 3) & 1;
        r.sn = (int16_t)((info->hdr[22] | (info->hdr[23] << 8)) >> 4);
    }
    memcpy(r.buf, info->buf, sizeof(r.buf));
    if (xQueueSend(s_q, &r, 0) != pdTRUE) {
        s_drop++;
    }
}

static void writer_task(void *arg)
{
    (void)arg;
    rec_t r;
    for (;;) {
        xQueueReceive(s_q, &r, portMAX_DELAY);
        float a[NSUB], mx = 0;
        for (int i = 0; i < NSUB; i++) {
            a[i] = sqrtf((float)(r.buf[2 * i] * r.buf[2 * i] + r.buf[2 * i + 1] * r.buf[2 * i + 1]));
            /* the first four bytes can be invalid: they must not set the scale */
            if (a[i] > mx && !(r.fwi && i < 2)) {
                mx = a[i];
            }
        }
        if (mx <= 0) {
            continue;
        }
        uint8_t q[NSUB];
        for (int i = 0; i < NSUB; i++) {
            float v = roundf(a[i] * 255.0f / mx);
            q[i] = a[i] <= 0 ? 0 : (v < 1 ? 1 : (v > 255 ? 255 : (uint8_t)v));
        }
        unsigned char b64[96];
        size_t n = 0;
        mbedtls_base64_encode(b64, sizeof(b64), &n, q, NSUB);
        say("C,%" PRIu32 ",%" PRIu32 ",%u,%d,%u,%u,%s\n", r.n, r.t_us, r.retry, r.sn, r.sch, r.fwi, (char *)b64);
    }
}

/* ---- one ping every PING_MS, whether or not the last one was answered ---- */

static void ping_task(void *arg)
{
    (void)arg;
    int sock = -1;
    uint16_t seq = 0;
    uint8_t rx[128], pkt[sizeof(struct icmp_echo_hdr) + PING_BYTES] = {0};
    TickType_t last = xTaskGetTickCount();
    for (;;) {
        if (!s_ip) {
            if (sock >= 0) {
                close(sock);
                sock = -1;
            }
            vTaskDelay(pdMS_TO_TICKS(50));
            last = xTaskGetTickCount();
            continue;
        }
        if (sock < 0 && (sock = socket(AF_INET, SOCK_RAW, IPPROTO_ICMP)) < 0) {
            vTaskDelay(pdMS_TO_TICKS(500));
            continue;
        }
        struct sockaddr_in to = {.sin_family = AF_INET, .sin_addr.s_addr = s_gw};
        struct icmp_echo_hdr *h = (struct icmp_echo_hdr *)pkt;
        ICMPH_TYPE_SET(h, ICMP_ECHO);
        ICMPH_CODE_SET(h, 0);
        h->id = lwip_htons(PING_ID);
        h->seqno = lwip_htons(++seq);
        h->chksum = 0;
        h->chksum = inet_chksum(pkt, sizeof(pkt));
        if (sendto(sock, pkt, sizeof(pkt), 0, (struct sockaddr *)&to, sizeof(to)) >= 0) {
            s_ping++;
        }
        while (recv(sock, rx, sizeof(rx), MSG_DONTWAIT) > 0) {
        }
        vTaskDelayUntil(&last, pdMS_TO_TICKS(PING_MS));
    }
}

/* ---- Wi-Fi ---- */

static void on_event(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    (void)arg;
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_CONNECTED) {
        wifi_event_sta_connected_t *e = data;
        wifi_ap_record_t ap = {0};
        esp_wifi_sta_get_ap_info(&ap);
        memcpy(s_peer, e->bssid, 6);
        s_peer_ok = true;
        say("CONN,%u,%d\n", e->channel, ap.second);
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        wifi_event_sta_disconnected_t *e = data;
        s_peer_ok = s_ip = false;
        if (s_want) {
            say("DISC,%u\n", e->reason);
            esp_wifi_connect();
        }
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        ip_event_got_ip_t *e = data;
        s_gw = e->ip_info.gw.addr;
        s_frames = s_drop = s_ping = 0;
        s_ip = true;
        say("IP\n");
    }
}

static void leave(void)
{
    s_want = false;
    s_ip = s_peer_ok = false;
    esp_wifi_disconnect();
    wifi_config_t blank = {0};
    vTaskDelay(pdMS_TO_TICKS(100));
    esp_wifi_set_config(WIFI_IF_STA, &blank);
}

static bool decode(const char *in, uint8_t *out, size_t cap)
{
    size_t n = 0;
    return mbedtls_base64_decode(out, cap, &n, (const unsigned char *)in, strlen(in)) == 0;
}

static void command(char *line, int port)
{
    s_port = port;
    if (!strcmp(line, "WHO")) {
        say("HELLO,routerflip," VERSION "\n");
    } else if (!strcmp(line, "STOP")) {
        leave();
        say("STOPPED\n");
    } else if (!strncmp(line, "WIFI ", 5)) {
        char *save = NULL;
        strtok_r(line, " ", &save);
        char *cc = strtok_r(NULL, " ", &save), *ssid = strtok_r(NULL, " ", &save), *pass = strtok_r(NULL, " ", &save);
        wifi_config_t wc = {0};
        uint8_t name[33] = {0}, key[65] = {0};
        if (!cc || !ssid || !pass || !decode(ssid, name, 32) || (strcmp(pass, "-") && !decode(pass, key, 64))) {
            say("ERR,command\n");
            return;
        }
        leave();
        if (esp_wifi_set_country_code(cc, true) != ESP_OK) {
            esp_wifi_set_country_code("01", true);
        }
        memcpy(wc.sta.ssid, name, 32);
        memcpy(wc.sta.password, key, 64);
        wc.sta.scan_method = WIFI_ALL_CHANNEL_SCAN;
        wc.sta.sort_method = WIFI_CONNECT_AP_BY_SIGNAL;
        wc.sta.threshold.authmode = key[0] ? WIFI_AUTH_WPA2_PSK : WIFI_AUTH_OPEN;
        wc.sta.pmf_cfg.capable = true;
        esp_err_t e = esp_wifi_set_config(WIFI_IF_STA, &wc);
        memset(&wc, 0, sizeof(wc));
        memset(key, 0, sizeof(key));
        if (e != ESP_OK) {
            say("ERR,config\n");
            return;
        }
        s_want = true;
        esp_wifi_connect();
    }
    memset(line, 0, strlen(line));
}

static void read_task(void *arg)
{
    int port = (int)(intptr_t)arg;
    char line[LINE_MAX_LEN];
    size_t n = 0;
    uint8_t c;
    for (;;) {
        int got = port == PORT_USB ? usb_serial_jtag_read_bytes(&c, 1, portMAX_DELAY)
                                   : uart_read_bytes(UART_NUM_0, &c, 1, portMAX_DELAY);
        if (got != 1) {
            continue;
        }
        if (c == '\n' || c == '\r') {
            line[n] = 0;
            if (n) {
                command(line, port);
            }
            n = 0;
        } else if (n < sizeof(line) - 1) {
            line[n++] = (char)c;
        } else {
            n = 0;
        }
    }
}

void app_main(void)
{
    s_out = xSemaphoreCreateMutex();
    s_q = xQueueCreate(128, sizeof(rec_t));
    usb_serial_jtag_driver_config_t uc = {.tx_buffer_size = 16384, .rx_buffer_size = 1024};
    ESP_ERROR_CHECK(usb_serial_jtag_driver_install(&uc));
    ESP_ERROR_CHECK(uart_driver_install(UART_NUM_0, 1024, 16384, 0, NULL, 0));
    ESP_ERROR_CHECK(uart_set_baudrate(UART_NUM_0, BAUD));

    nvs_flash_init(); /* radio calibration only: the network name and password are never stored */
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_netif_create_default_wifi_sta();
    wifi_init_config_t ic = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&ic));
    ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_event, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, on_event, NULL));
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_set_protocol(WIFI_IF_STA, WIFI_PROTOCOL_11B | WIFI_PROTOCOL_11G | WIFI_PROTOCOL_11N));
    ESP_ERROR_CHECK(esp_read_mac(s_self, ESP_MAC_WIFI_STA));
    ESP_ERROR_CHECK(esp_wifi_start());

    /* The same settings as the recordings of the RippleSign paper: no smoothing across subcarriers, no merging */
    wifi_csi_config_t cc = {.lltf_en = true, .htltf_en = true, .stbc_htltf2_en = true, .ltf_merge_en = false,
                            .channel_filter_en = false, .manu_scale = false};
    ESP_ERROR_CHECK(esp_wifi_set_csi_config(&cc));
    ESP_ERROR_CHECK(esp_wifi_set_csi_rx_cb(csi_cb, NULL));
    ESP_ERROR_CHECK(esp_wifi_set_csi(true));
    ESP_ERROR_CHECK(esp_wifi_set_ps(WIFI_PS_NONE));

    xTaskCreatePinnedToCore(read_task, "rx_uart", 4096, (void *)PORT_UART, 6, NULL, 1);
    xTaskCreatePinnedToCore(read_task, "rx_usb", 4096, (void *)PORT_USB, 6, NULL, 1);
    xTaskCreatePinnedToCore(writer_task, "out", 4096, NULL, 5, NULL, 1);
    xTaskCreatePinnedToCore(ping_task, "ping", 4096, NULL, 10, NULL, 1);
    for (;;) {
        vTaskDelay(pdMS_TO_TICKS(1000));
        int rssi = 0;
        if (s_ip && esp_wifi_sta_get_rssi(&rssi) == ESP_OK) {
            say("STAT,%" PRIu32 ",%" PRIu32 ",%" PRIu32 ",%d\n", s_frames, s_drop, s_ping, rssi);
        }
    }
}
