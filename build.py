"""Pack the page, its script and the firmware into one file, dist/routerflip.html.

python3 build.py            use the firmware in firmware/prebuilt
python3 build.py --fresh    first copy the firmware just built in firmware/build to firmware/prebuilt
"""
import base64
import json
import pathlib
import shutil
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent
IMAGES = {0x0: "bootloader/bootloader.bin", 0x8000: "partition_table/partition-table.bin", 0x10000: "routerflip.bin"}
prebuilt = ROOT / "firmware/prebuilt"

if "--fresh" in sys.argv:
    for name in IMAGES.values():
        shutil.copy(ROOT / "firmware/build" / name, prebuilt / pathlib.Path(name).name)

firmware = [{"address": a, "data": base64.b64encode((prebuilt / pathlib.Path(n).name).read_bytes()).decode()}
            for a, n in IMAGES.items()]
script = subprocess.run(["npx", "esbuild", "web/app.js", "--bundle", "--minify", "--format=esm", "--charset=ascii"],
                        cwd=ROOT, check=True, stdout=subprocess.PIPE).stdout.decode().replace("</script", "<\\/script")
page = (ROOT / "web/page.html").read_text(encoding="utf-8")
page = page.replace("/*FIRMWARE*/", json.dumps(firmware)).replace("/*SCRIPT*/", script)
(ROOT / "dist").mkdir(exist_ok=True)
(ROOT / "dist/routerflip.html").write_text(page, encoding="utf-8")
print("dist/routerflip.html", len(page), "characters")
