# Wiflip

Does your router flip like a coin?

Wiflip (Wi-Fi + flip) tells you. Some Wi-Fi routers change the shape of their signal at random from one frame to the
next. A motion sensor that works with Wi-Fi can mistake that for a person, even in an empty room. It measures this:
plug an ESP32-S3 into a computer, open one page, and get the answer in under a minute. It only joins the network you
name, pings its router and listens to the replies.

![The result page: "Your router flips like a coin", 200 black and white dots in random order, and 47% of neighbouring frames switched](docs/result.png)

*Result for an ipTIME AX1500R. Each dot is one Wi-Fi frame.*

**Status:** early test version.

## Use it

You need an ESP32-S3 board that you can spare, a USB cable, and Chrome or Edge on a computer. Safari and Firefox cannot
talk to the board.

1. Open **https://wiflip.acvi.net/**, or build the page (below) and open `dist/wiflip.html`.
2. **Connect your board** and pick it from the list.
3. **Install and continue.** This replaces the program on the board. It is needed once.
4. Enter the name and password of the router's **2.4 GHz** network, and start the check.

The name and password go to the board over the cable. They stay in its memory, are never written to its flash, and are
wiped when the check ends. The recorded signal stays on your computer.

### Read the result

The big number is the share of neighbouring frames that changed sides.

| The page says | Number | Meaning |
|---|---|---|
| **Your router flips like a coin**, or **keeps flipping** | 10% or more | The signal changes sides again and again. A motion sensor can read that as movement. |
| **Your router flips now and then** | 2% to 10% | Some frames change sides. Check again with nobody moving. |
| **Your router flips, then stays** | 2% or less | The signal stays on one side for a while, then on the other. Each change can look like a short movement. |
| **Your router holds steady** | 2% or less | The signal stayed on one side during this check, except for moments that the page then mentions. |
| **No ripple to flip** | none | The signal has no clear ripple, as with a router that has one transmit antenna. |
| **Too unsettled to tell** | none | Too few frames show the ripple clearly. Move the board or the router's antennas, keep the room still and check again. |

### If something goes wrong

- **The port could not be opened.** Something else is using the board. Close other tabs with this page and any serial
  monitor, unplug the board, plug it in again and retry.
- **The board is not in the list.** Try another USB cable; some only charge.
- **The board does not answer while installing.** Hold BOOT, press RESET once, let go of BOOT, then try again.
- **The board cannot find or join the network.** Check the name and the password. The ESP32-S3 has no 5 GHz, and a
  network that allows only WPA3 may not work.

## What it measures

A router with two transmit chains leaves a ripple across the Wi-Fi channel. If the relative sign of the two chains
changes, the ripple moves by half a period: hills and valleys trade places. The board pings the router 100 times a
second and records the channel estimate (CSI) of every reply. The page fits the ripple of each frame and counts how
often neighbouring frames are on different sides. If a frame is on side A with probability *p* and every frame is drawn
at random, that share is 2*p*(1 − *p*).

The method comes from [ESP32-CSI-RippleSign](https://github.com/composedly13/ESP32-CSI-RippleSign).

## What has been checked

| Signal | Neighbouring frames that switched | Result |
|---|---|---|
| Campus access point (model not identified), measured with this tool, sitting still | 0% | steady |
| The same, someone moving next to the board | 0% | steady |
| SK Broadband GW-ME6130 (made by Mercury), two positions, partition walls in between | 0% and 0% | steady |
| ipTIME AX1500R, measured with this tool, two checks at 40 MHz | 46.1% and 48.8% | flips |
| The same at 20 MHz, with space-time coding (STBC) on and off | 48.1% and 47.1% | flips |
| ipTIME N2plus-i, measured with this tool, two checks | 47.3% and 36.3% | flips |
| ipTIME AX6008M (four transmit antennas), measured with this tool, two checks | 0.1% and 0% | steady; in the first check it took another shape twice, for 10 frames |
| ipTIME AX2004T, stored [recording](https://huggingface.co/datasets/TaeyounKim/ESP32-CSI-RippleSign) of someone walking | 43.1% | flips |

The code of the paper gives 46.1% for the first check of the AX1500R and 43.1% for the AX2004T, counting neighbouring frames with a clear
ripple as this tool does. In the two recordings of the campus access point, movement turned the ripple by at most 18
degrees between neighbouring clear frames; a flip turns it by about 180.

The two sides have no fixed name. If someone moves enough to shift the ripple by half a period, A and B trade places;
the switching rate stays the same. The limits of the verdict (10% and more: flips, 2% and less: steady) are
provisional.

## Build

```bash
npm ci
python3 build.py          # writes dist/wiflip.html, one file with the page and the firmware
```

The firmware in `firmware/prebuilt` was built with ESP-IDF 5.4.1. To build it yourself:

```bash
cd firmware && idf.py build && cd .. && python3 build.py --fresh
```

## Layout

```
firmware/   ESP32-S3 program: joins the network, pings the router, sends the CSI amplitudes over USB
web/        flip.js: the analysis; device.js: USB and installing; app.js, page.html: the page
docs/       the picture above
tests/      simulated frames checked against the RippleSign code, and the page run with a pretend board
```

## License

MIT, see [LICENSE](LICENSE). The page contains [esptool-js](https://github.com/espressif/esptool-js) and the firmware
contains [ESP-IDF](https://github.com/espressif/esp-idf), both by Espressif under the Apache License 2.0.
