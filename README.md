# Wiflip

Does your router flip like a coin?

Wiflip (Wi-Fi + flip) tells you. Some Wi-Fi routers change the shape of their signal at random from one frame to the
next. A motion sensor that works with Wi-Fi can mistake that for a person, even in an empty room. It measures this:
plug an ESP32-S3 into a computer, open one page, and get the answer in under a minute. It only joins the network you
name, pings its router and listens to the replies.

![A check from start to end: connect the board, name the network, wait 30 seconds, and read "Your router flips like a coin", 47%](docs/demo.gif)

*A real check of an ipTIME N2plus-i, replayed in the page. The 30 seconds run at 4x speed.*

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

![The result page: "Your router flips like a coin", 200 black and white dots in random order, and 47% of neighbouring frames switched](docs/result.png)

*Result for an ipTIME AX1500R. Each dot is one Wi-Fi frame.*

The big number is the share of neighbouring frames that changed sides. The limits are provisional.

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

The method comes from this preprint, which has not been peer-reviewed:

> Taeyoun Kim, "Frame-Preserving Correction of Random Ripple Sign Inversion in ESP32 Wi-Fi Channel State Information
> for Device-Free Human Motion Sensing," Preprints.org, 2026. [Paper](https://www.preprints.org/manuscript/202612.3149/v1) |
> [Code](https://github.com/composedly13/ESP32-CSI-RippleSign) |
> [Video about the paper, 8 min](https://www.youtube.com/watch?v=BVqrXWy6JRI)

## Routers measured

| Router | Neighbouring frames that switched | Result |
|---|---|---|
| ipTIME AX2004T | 43% ([stored recording](https://huggingface.co/datasets/TaeyounKim/ESP32-CSI-RippleSign)) | **flips** |
| ipTIME AX1500R | 46% to 49% | **flips** |
| ipTIME N2plus-i | 36% to 47% | **flips** |
| D-Link DIR-850L (A1) | 26% to 52% | **flips** |
| ipTIME AX6008M | 0.1% or less | steady |
| SK Broadband GW-ME6130 | 0% | steady |
| ipTIME A8004T | not measurable | no ripple |

The A8004T has four transmit antennas, and its signal showed no ripple that this tool can follow.
One unit of each model was measured, so another unit or firmware can differ. How each was measured, and what is still
open, is in the [issues](https://github.com/composedly13/Wiflip/issues).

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
docs/       the pictures above
tests/      simulated frames checked against the RippleSign code, and the page run with a pretend board
```

## License

MIT, see [LICENSE](LICENSE). The page contains [esptool-js](https://github.com/espressif/esptool-js) and the firmware
contains [ESP-IDF](https://github.com/espressif/esp-idf), both by Espressif under the Apache License 2.0.
