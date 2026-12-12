"""Tester för att wd2 är standardgränssnittet på webbdashboarden och /wd2/ redirectar dit."""
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def test_wd2_ar_standard_och_wd2_rutt_redirectar():
    py = (ROOT / "webdashboard/app.py").read_text(encoding="utf-8")
    assert '@app.get("/wd2")' in py
    assert '@app.get("/wd2/")' in py
    assert py.index('@app.get("/wd2/")') < py.index('@app.get("/{full_path:path}")')
    assert '"wd2/wd2.css", "wd2/wd2.js"' in py

    html = (ROOT / "webdashboard/static/index.html").read_text(encoding="utf-8")
    js = (ROOT / "webdashboard/static/wd2/wd2.js").read_text(encoding="utf-8")
    css = (ROOT / "webdashboard/static/wd2/wd2.css").read_text(encoding="utf-8")
    assert "<base" not in html
    assert html.index("static/app.js") < html.index("static/wd2/wd2.js")
    assert "static/wd2/wd2.css" in html and 'id="bnav"' in html and 'id="themebtn"' in html
    assert 'href="mobile/"' in html
    assert "kurvlabb" in js and "bnav" in js and "html.w2m" in css


def test_design_1_2_3_header_hem_kontrast_tryckytor():
    """Designgenomlysning 2026-12-12, fixordning 1-3."""
    js = (ROOT / "webdashboard/static/wd2/wd2.js").read_text(encoding="utf-8")
    css = (ROOT / "webdashboard/static/wd2/wd2.css").read_text(encoding="utf-8")
    style = (ROOT / "webdashboard/static/style.css").read_text(encoding="utf-8")
    app = (ROOT / "webdashboard/static/app.js").read_text(encoding="utf-8")
    # 1: header A - overflow-knapp + sällanåtgärder med etiketter i Mer-menyn
    assert "w2-morebtn" in js and "Fler åtgärder" in js
    assert "w2-sub-mobile" in js and "Växla tema" in js and "Logga ut" in js
    assert 'html.w2m #themebtn, html.w2m #logoutbtn { display:none; }' in css
    # 2: promo-banners efter hus/följsamhet, besparing efter KPI, husbild dold på mobil
    assert "androidpromoslot" in js and "plannerslot" in js and ".w2-two" in js
    assert "html.w2m .w2-house { display:none; }" in css
    assert "html.w2m .grid { grid-template-columns:repeat(2,1fr);" in css
    # 3: ljust tema AA-färger + tryckytor minst 44 px
    assert "--acc:#067a5c" in style and "--warn:#b45309" in style and "--bad:#b91c1c" in style
    assert "min-height:44px; height:44px" in style  # .icobtn
    assert ".seg button { min-height:44px;" in style
    assert "background:var(--acc);color:#04251c" in app  # Aktivera gratis, mörk text på grönt
