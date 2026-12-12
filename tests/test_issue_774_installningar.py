"""#774 punkt 8: Inställningar i fyra grupper, status på System, Dina bilar."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
STATUS_CARDS = (
    "snapshotstatuscard",
    "hotwaterstatuscard",
    "hotwatercontrolcard",
    "smartplugstatuscard",
)
NOTE = "Det här är vad Home Assistant visade vid skanningen. Det som gäller nu står under Dina bilar."


def _between(src, start, end):
    i = src.index(start)
    return src[i:src.index(end, i)]


def test_installningar_har_fyra_grupper_och_status_ligger_pa_system():
    js = (ROOT / "webdashboard/static/app.js").read_text()
    settings = _between(js, "async function renderInstallningar", "async function runModbusScan")
    status = _between(js, "function houseStatusCardsHtml", "function mountHouseStatus")
    system = _between(js, "async function renderSystem", "async function renderInstalls")
    order = [
        'settingsGroupHtml("utrustning"', "Dina bilar", "discoverResults", "signcard",
        "sensorcard", "hacard", "scanmodbusbtn", "modbusScanResults",
        'settingsGroupHtml("elpris"', "pricecard", "batplancard", "batpowercard",
        'settingsGroupHtml("styrning"', "shadowcard", "mqttcard",
        'settingsGroupHtml("appen"', "phonecard", "notifycard",
        "supportcard", "setlang", "sponsornotice", "wireSettingsNav()",
    ]
    pos = -1
    for token in order:
        found = settings.index(token)
        assert found > pos, token
        pos = found
    assert "Bilar i house_config.yaml" not in settings
    assert "mountSnapshotStatus" not in settings
    for card in STATUS_CARDS:
        assert card not in settings
        assert card in status
    assert ">Status</h2>" in status
    assert system.index("loadUpdates") < system.index("houseStatusCardsHtml()")
    assert "mountHouseStatus()" in system
    assert 'currentPage !== "system"' in system
    css = (ROOT / "webdashboard/static/style.css").read_text()
    assert ".setnav { position:sticky;" in css
    assert ".setnavbtn { min-height:44px;" in css
    assert NOTE in js


def test_nya_orden_finns_pa_engelska_och_tjeckiska():
    keys = [
        "Dina bilar", "Utrustning", "Elpris och batteri", "Styrning", "Appen",
        "Inställningar", "Status", NOTE,
    ]
    for name in ("en.json", "cs.json"):
        data = json.loads((ROOT / "smartbox/i18n" / name).read_text())
        for key in keys:
            assert data.get(key), (name, key)


@pytest.mark.skipif(shutil.which("node") is None, reason="Node.js required")
def test_undermenyn_foljer_gruppen_och_statuskorten_ar_egna():
    script = r"""
const fs = require("fs"), vm = require("vm"), assert = require("assert/strict");
const source = fs.readFileSync("webdashboard/static/app.js", "utf8");
const start = source.indexOf("const SETTINGS_GROUPS");
const end = source.indexOf("async function renderInstallningar");
const esc = (s) => String(s);
const buttons = ["utrustning", "elpris", "styrning", "appen"].map((id) => {
  const b = { dataset: { set: id }, attrs: {}, on: false };
  b.classList = { toggle(name, on) { if (name === "on") b.on = !!on; } };
  b.setAttribute = (k, v) => { b.attrs[k] = v; };
  b.removeAttribute = (k) => { delete b.attrs[k]; };
  return b;
});
const tops = { "set-utrustning": 40, "set-elpris": 400, "set-styrning": 800, "set-appen": 1200 };
const sections = {};
for (const id of Object.keys(tops)) {
  sections[id] = {
    id,
    scrolled: false,
    getBoundingClientRect: () => ({ top: tops[id] }),
    scrollIntoView() { this.scrolled = true; },
  };
}
const nav = { isConnected: true, querySelectorAll: () => buttons };
const main = {
  _setnav: null,
  listener: null,
  getBoundingClientRect: () => ({ top: 0 }),
  querySelector: () => nav,
  addEventListener(type, fn) { this.listener = fn; },
  removeEventListener(type, fn) { if (this.listener === fn) this.listener = null; },
};
sections.main = main;
const document = { getElementById: (id) => sections[id] || null };
const ctx = { esc, document, assert, buttons, sections, tops, nav, main };
vm.runInNewContext(source.slice(start, end) + `
const html = settingsNavHtml(SETTINGS_GROUPS);
assert.deepEqual([...html.matchAll(/data-set="([^"]+)"/g)].map((m) => m[1]), ["utrustning", "elpris", "styrning", "appen"]);
const price = settingsGroupHtml("elpris", '<div id="pricecard"></div>');
assert.ok(price.includes('id="set-elpris"') && price.indexOf("Elpris och batteri") < price.indexOf("pricecard"));
assert.throws(() => settingsGroupHtml("saknas", ""));
const status = houseStatusCardsHtml();
for (const id of ["snapshotstatuscard", "hotwaterstatuscard", "hotwatercontrolcard", "smartplugstatuscard"]) {
  assert.ok(status.includes('id="' + id + '"'), id);
}
assert.ok(!status.includes("Dina bilar"));
wireSettingsNav();
`, ctx);
assert.equal(buttons.filter((b) => b.on).map((b) => b.dataset.set).join(), "utrustning");
assert.equal(buttons[0].attrs["aria-current"], "true");
buttons[1].onclick();
assert.equal(sections["set-elpris"].scrolled, true);
tops["set-elpris"] = 50;
main.listener();
assert.equal(buttons.filter((b) => b.on).map((b) => b.dataset.set).join(), "elpris");
assert.equal(buttons[1].attrs["aria-current"], "true");
assert.equal(buttons[0].attrs["aria-current"], undefined);
nav.isConnected = false;
main.listener();
assert.equal(main.listener, null);
assert.equal(main._setnav, null);
"""
    subprocess.run(["node", "-e", script], cwd=ROOT, check=True)
