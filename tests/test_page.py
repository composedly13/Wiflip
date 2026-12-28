"""Run the built page in Chromium with a pretend board: python3 tests/test_page.py cases.json"""
import json
import pathlib
import sys

from playwright.sync_api import sync_playwright

PAGE = (pathlib.Path(__file__).resolve().parents[1] / "dist/routerflip.html").as_uri()
TITLES = {"flips": "flips like a coin", "steady": "holds steady", "sometimes": "now and then", "noripple": "No ripple",
          "runs": "then stays", "unclear": "Too unsettled"}
BOARD = """(() => {
  const c = %s, refuse = %s, enc = new TextEncoder();
  let ctl, timer;
  window.sent = [];
  const out = (s) => ctl.enqueue(enc.encode(s + '\\r\\n'));
  const port = {
    getInfo: () => ({}),
    async open() {
      this.readable = new ReadableStream({ start(x) { ctl = x; } });
      this.writable = new WritableStream({ write(b) {
        const t = new TextDecoder().decode(b).trim();
        sent.push(t);
        if (t === 'WHO') { out('boot noise'); out('HELLO,routerflip,0.1.0'); }
        if (t === 'STOP') clearInterval(timer);
        if (!t.startsWith('WIFI')) return;
        if (refuse) { for (let i = 0; i < 5; i++) out('DISC,15'); return; }
        out('CONN,13,1'); out('IP');
        let i = 0;
        timer = setInterval(() => {
          let s = '';
          for (let k = 0; k < 50 && i < c.a.length; k++, i++) s += ['C', i + 1, c.us[i], 0, i, c.sch, 0, btoa(String.fromCharCode(...c.a[i]))].join(',') + '\\n';
          ctl.enqueue(enc.encode(s.slice(0, 777))); ctl.enqueue(enc.encode(s.slice(777)));
        }, 100);
      } });
    },
    async close() { this.readable = null; },
  };
  Object.defineProperty(navigator, 'serial', { value: { requestPort: async () => port, getPorts: async () => [port] } });
  const real = performance.now.bind(performance);
  performance.now = () => real() * 5;  // five times faster than a real check
})()"""

cases = json.load(open(sys.argv[1]))
with sync_playwright() as p:
    browser = p.chromium.launch()

    def start(case, refuse=False):
        page = browser.new_page(viewport=dict(width=1280, height=860))
        page.on("pageerror", lambda e: sys.exit(f"page error: {e}"))
        page.add_init_script(BOARD % (json.dumps(case), json.dumps(refuse)))
        page.goto(PAGE)
        page.click("#connect")
        page.fill("#ssid", "공유기 5")
        page.fill("#password", "not-a-real-one")
        page.click("#form button")
        return page

    for verdict in dict.fromkeys(c["verdict"] for c in cases):
        page = start(next(c for c in cases if c["verdict"] == verdict))
        page.wait_for_selector("#basis", state="visible", timeout=30000)
        title = page.inner_text("#title")
        print(verdict, "->", title)
        assert TITLES[verdict] in title
        assert page.input_value("#password") == ""     # not kept in the page
        assert page.evaluate("sent").count("STOP") == 1  # the board is told to forget it
        page.fill("#model", " My/router: AX 1 ")
        with page.expect_download() as saved:
            page.click("#save")
        assert saved.value.suggested_filename == "routerflip-recording-My-router-AX-1.csv"
        page.click("#again")
        page.click("#form button")
        assert page.input_value("#model") == ""        # the next check may be of another router
        page.close()

    page = start(cases[0], refuse=True)
    page.wait_for_selector("#problem", state="visible")
    assert "password" in page.inner_text("#problem")
    page = browser.new_page()
    page.goto(PAGE)
    page.click("[data-example]:visible")
    page.wait_for_selector("#basis", state="visible", timeout=30000)
    assert "example" in page.inner_text("#basis")
print("ok")
