"""Psycheion's app against a fake robot and a fake voice server: what passes through, what doesn't, and that
the body's tokens never come back out."""
from __future__ import annotations

import json

import httpx
import pytest
from fastapi.testclient import TestClient

from seren_meninges import ServerConfig
from seren_psycheion.app import create_app
from seren_psycheion.config import Endpoint, PsycheionConfig, SomaConfig, load_config

ROBOT_TOKEN, VOICE_TOKEN = "robot-secret-123", "voice-secret-456"
STATUS = {"ok": True, "firmware": "1.6.2", "uptimeMs": 60000, "resetReason": "software",
          "leds": "000000" * 12, "settings": {"dimmer": 80, "volume": 70, "brightness": 75, "night": None,
                                              "applied": {"dimmer": 80, "volume": 70, "brightness": 75}},
          "batteryLevel": 90, "charging": False, "freeInternalHeap": 44000, "freePsram": 6000000, "face": "studio"}
VOICE_SETTINGS = {"night": {"enabled": False, "start": "22:30", "end": "07:00", "dimmer": 15, "volume": 30, "brightness": 20},
                  "work_hours": {"days": [0, 1, 2, 3, 4], "start": 8, "end": 17},
                  "channel": {"dead_air_seconds": 60}, "night_now": False}


def all_paths(app) -> set:
    """Every route's path, into included routers too (FastAPI wraps those without a .path)."""
    out, stack = set(), list(app.routes)
    while stack:
        r = stack.pop()
        if getattr(r, "path", None):
            out.add(r.path)
        # an included router: older FastAPI flattens it, 0.16x keeps it whole as .original_router
        inner = getattr(r, "original_router", None) or getattr(r, "router", None) or r
        stack.extend(getattr(inner, "routes", None) or [] if inner is not r else getattr(r, "routes", None) or [])
    return out


class Body:
    """A fake robot and voice server that check the tokens they're handed."""

    def __init__(self, robot_up=True, appendages=None):
        self.robot_up = robot_up
        self.appendages = appendages     # GET /api/appendages's answer; None is a firmware without the route
        self.seen = []

    def robot(self, request: httpx.Request) -> httpx.Response:
        self.seen.append(("robot", request.method, request.url.path, request.content))
        if not self.robot_up:
            raise httpx.ConnectError("down", request=request)
        if request.headers.get("X-StackChan-Token") != ROBOT_TOKEN:
            return httpx.Response(401, json={"error": "bad or missing token " + request.headers.get("X-StackChan-Token", "")})
        if request.url.path == "/api/status":
            return httpx.Response(200, json=STATUS)
        if request.url.path == "/api/settings":
            body = json.loads(request.content or b"{}")
            s = dict(STATUS["settings"], **body)
            return httpx.Response(200, json={"ok": True, "settings": s})
        if request.url.path == "/api/appendages" and self.appendages is not None:
            return httpx.Response(200, json=self.appendages)
        return httpx.Response(404, json={"error": "no"})

    def voice(self, request: httpx.Request) -> httpx.Response:
        self.seen.append(("voice", request.method, request.url.path, request.content))
        if request.headers.get("Authorization") != f"Bearer {VOICE_TOKEN}":
            return httpx.Response(401, text="bad token")
        if request.url.path == "/status":
            return httpx.Response(200, json={"ok": True, "device": False, "speaking": False})
        if request.url.path == "/settings" and request.method == "GET":
            return httpx.Response(200, json=VOICE_SETTINGS)
        if request.url.path == "/settings":
            body = json.loads(request.content)
            if body.get("night", {}).get("start") == "99:00":
                return httpx.Response(400, text="night.start is a time like 22:30")
            return httpx.Response(200, json=VOICE_SETTINGS)
        if request.url.path == "/touch":
            return httpx.Response(200, json={"events": [{"seq": 1, "t": 1.0, "kind": "scritch", "t_ms": 5, "ms": 100,
                                                         "showed": "relaxed", "scratching": True}],
                                             "last": 1, "hand": {"down": True, "from_ms": 5, "to_ms": 3000}})
        return httpx.Response(404)


def client(body: Body, bearer: str = "") -> TestClient:
    cfg = PsycheionConfig(server=ServerConfig(host="127.0.0.1", port=7429, bearer_token=bearer),
                          soma=SomaConfig(robot=Endpoint(url="http://bot:8080", token=ROBOT_TOKEN),
                                          voice=Endpoint(url="http://voice:7480", token=VOICE_TOKEN)))
    app = create_app(cfg, robot_transport=httpx.MockTransport(body.robot), voice_transport=httpx.MockTransport(body.voice),
                     run_buildups=False)
    return TestClient(app)


def test_snapshot_carries_both_sides():
    with client(Body()) as c:
        r = c.get("/api/soma").json()
    assert r["robot"]["face"] == "studio" and r["voice"]["ok"] and r["voice_settings"]["night"]["start"] == "22:30"
    assert r["robot_error"] is None and r["voice_error"] is None


def test_one_side_down_doesnt_hide_the_other():
    with client(Body(robot_up=False)) as c:
        r = c.get("/api/soma").json()
    assert r["robot"] is None and "can't reach the robot at http://bot:8080" in r["robot_error"]
    assert r["voice"]["ok"]


def test_the_bodys_tokens_never_come_back_out():
    with client(Body()) as c:
        pages = [c.get("/api/soma").text, c.get("/viewer").text, c.get("/api/soma/touch").text,
                 c.post("/api/soma/robot/settings", json={"dimmer": 40}).text]
    for page in pages:
        assert ROBOT_TOKEN not in page and VOICE_TOKEN not in page


def test_a_refused_token_says_so_without_echoing_anything():
    body = Body()
    cfg_bad = PsycheionConfig(soma=SomaConfig(robot=Endpoint(url="http://bot:8080", token="wrong-one"),
                                              voice=Endpoint(url="http://voice:7480", token=VOICE_TOKEN)))
    app = create_app(cfg_bad, robot_transport=httpx.MockTransport(body.robot), voice_transport=httpx.MockTransport(body.voice))
    with TestClient(app) as c:
        r = c.get("/api/soma").json()
    assert r["robot_error"] == "the robot at http://bot:8080 refused the token"
    assert "wrong-one" not in json.dumps(r)


def test_robot_settings_are_checked_then_passed_on():
    body = Body()
    with client(body) as c:
        ok = c.post("/api/soma/robot/settings", json={"dimmer": 40, "brightness": 50})
        too_dim = c.post("/api/soma/robot/settings", json={"brightness": 2})
        not_a_number = c.post("/api/soma/robot/settings", json={"volume": "loud"})
    assert ok.status_code == 200 and ok.json()["dimmer"] == 40
    assert too_dim.status_code == 400 and "5 to 100" in too_dim.json()["detail"]
    assert not_a_number.status_code == 400
    sent = [json.loads(b) for who, m, p, b in body.seen if p == "/api/settings"]
    assert sent == [{"dimmer": 40, "brightness": 50}]


def test_voice_settings_pass_through_and_its_no_is_ours():
    with client(Body()) as c:
        ok = c.post("/api/soma/voice/settings", json={"night": {"enabled": True}})
        no = c.post("/api/soma/voice/settings", json={"night": {"start": "99:00"}})
    assert ok.status_code == 200 and ok.json()["channel"]["dead_air_seconds"] == 60
    assert no.status_code == 400 and "time like 22:30" in no.json()["detail"]


def test_touch_feed():
    with client(Body()) as c:
        r = c.get("/api/soma/touch", params={"after": 0}).json()
    assert r["events"][0]["showed"] == "relaxed" and r["events"][0]["scratching"] and r["hand"]["down"]


def test_bearer_guards_the_api_but_not_the_page():
    with client(Body(), bearer="psy-token") as c:
        assert c.get("/viewer").status_code == 200
        assert c.get("/health").status_code == 200
        assert c.get("/api/soma").status_code == 401
        assert c.get("/api/soma", headers={"Authorization": "Bearer psy-token"}).status_code == 200


def test_viewer_renders_on_the_shell():
    with client(Body()) as c:
        page = c.get("/viewer").text
    assert "Seren<b>Psycheion</b>" in page and 'id="console"' in page and "loadTouch" in page
    assert "no camera button" in page


def test_the_flashlights_night_ceiling_has_a_slider_that_starts_hidden():
    # The slider ships hidden and the script shows it only for a night that carries a `light`.
    with client(Body()) as c:
        page = c.get("/viewer").text
    assert 'id="nightLightRow" hidden' in page and 'id="nightLight"' in page
    # and it says it is a ceiling: a slider with the flashlight's name on it reads as its brightness
    assert 'id="nightLightNote" hidden' in page and "A ceiling, not a brightness" in page
    assert '$("nightLightRow").hidden = $("nightLightNote").hidden = n.light == null' in page
    assert "label.slider[hidden] { display:none; }" in page


def test_the_flashlights_night_ceiling_reaches_the_page_and_the_voice_server(monkeypatch):
    # What the voice server keeps is what the page is handed, not the shape's default,
    # and a change goes to the server as night.light.
    kept = json.loads(json.dumps(VOICE_SETTINGS))
    kept["night"]["light"] = 12
    monkeypatch.setitem(globals(), "VOICE_SETTINGS", kept)
    body = Body()
    with client(body) as c:
        seen = c.get("/api/soma").json()["voice_settings"]["night"]
        c.post("/api/soma/voice/settings", json={"night": {"light": 20}})
    assert seen["light"] == 12
    sent = [json.loads(b) for who, m, p, b in body.seen if who == "voice" and m == "POST"]
    assert sent == [{"night": {"light": 20}}]


MAP_FIRMWARE = {"ok": True, "kinds": ["switch", "pwm", "i2c"], "appendages": [
    {"name": "light", "kind": "pwm", "ok": True, "provides": ["light"], "pins": {"en": 9}, "actions": ["on", "off", "level"],
     "night": {"default": 28, "holding": 28}, "state": {"on": False, "level": 20, "msLeft": 0, "lightPercent": 1.6}},
    {"name": "fan", "kind": "i2c", "ok": True, "provides": ["airflow"], "actions": ["on", "off", "level"],
     "night": {"default": 20, "holding": 100}, "state": {"on": True, "level": 30, "msLeft": 240000, "rpm": 3720}},
    {"name": "buzzer", "kind": "switch", "ok": True, "provides": [], "actions": ["on", "off"]},
    {"name": "smoke", "kind": "pwm", "ok": False, "error": "pin 1 is the body's", "night": {"default": 10, "holding": 10}},
]}


def test_appendage_ceilings_come_from_what_the_robot_reports():
    # One entry per working appendage whose file takes a night ceiling: none without `night`, none refused.
    with client(Body(appendages=MAP_FIRMWARE)) as c:
        r = c.get("/api/soma/appendages").json()
    assert r["ceilings"] == {"light": {"default": 28, "holding": 28}, "fan": {"default": 20, "holding": 100}}
    assert [a["name"] for a in r["appendages"]] == ["light", "fan", "buzzer", "smoke"] and "i2c" in r["kinds"]
    assert r["appendages"][1]["state"]["rpm"] == 3720          # a kind's own reading rides through


def test_a_firmware_without_the_map_gives_no_ceilings_and_no_error():
    # Today's flashlight-only slice: no `night` on the appendage, so the card keeps night.light's slider.
    slice_one = {"ok": True, "appendages": [{"name": "light", "kind": "flashlight", "ok": True, "pins": {"en": 9}}]}
    with client(Body(appendages=slice_one)) as c:
        assert c.get("/api/soma/appendages").json()["ceilings"] == {}
    with client(Body()) as c:                                   # older still: no route at all
        r = c.get("/api/soma/appendages")
    assert r.status_code == 200 and r.json()["ceilings"] == {}
    with client(Body(robot_up=False)) as c:                     # but a robot that's down is said to be down
        assert c.get("/api/soma/appendages").status_code >= 500


def test_the_night_card_draws_appendage_sliders_only_from_reported_ceilings():
    with client(Body()) as c:
        page = c.get("/viewer").text
    assert 'id="nightAppendages"' in page and 'id="nightAppendagesNote" hidden' in page
    assert "fillNightAppendages(n, night)" in page and 'api("/api/soma/appendages")' in page
    assert "night({ appendages: { [name]: null } })" in page     # Default hands it back to its file
    assert "flashlight" not in page.split("async function fillNightAppendages", 1)[1].split("function somaDown", 1)[0]


def test_an_appendage_ceiling_goes_to_the_voice_server_as_the_map():
    body = Body()
    with client(body) as c:
        c.post("/api/soma/voice/settings", json={"night": {"appendages": {"fan": 15}}})
        c.post("/api/soma/voice/settings", json={"night": {"appendages": {"fan": None}}})
    sent = [json.loads(b) for who, m, p, b in body.seen if who == "voice" and m == "POST"]
    assert sent == [{"night": {"appendages": {"fan": 15}}}, {"night": {"appendages": {"fan": None}}}]


def test_root_is_the_family_info_route():
    body = Body()
    cfg = PsycheionConfig(soma=SomaConfig(robot=Endpoint(url="http://bot:8080", token=ROBOT_TOKEN),
                                          voice=Endpoint(url="http://voice:7480", token=VOICE_TOKEN)))
    cfg.updates.enabled = False
    app = create_app(cfg, robot_transport=httpx.MockTransport(body.robot), voice_transport=httpx.MockTransport(body.voice))
    with TestClient(app) as c:
        r = c.get("/")
    info = r.json()
    assert r.status_code == 200 and info["service"] == "seren-psycheion" and info["viewer"] == "/viewer"
    assert set(info["updates"]) == {"status", "distribution", "installed", "latest", "update_available", "detail", "checked_at"}
    assert info["updates"]["status"] == "disabled"


def test_no_route_takes_a_photo():
    with client(Body()) as c:
        paths = all_paths(c.app)
    assert not any("photo" in p or "camera" in p for p in paths), paths


def test_token_file_and_config(tmp_path, monkeypatch):
    tok = tmp_path / "control_token"
    tok.write_text("from-a-file\n", encoding="utf-8")
    assert Endpoint(token_file=str(tok)).resolve() == "from-a-file"
    assert Endpoint(token_file=str(tmp_path / "missing"), token="inline").resolve() == "inline"
    yml = tmp_path / "p.yaml"
    yml.write_text("soma:\n  robot:\n    url: http://10.0.0.5:8080\n    token_file: " + str(tok).replace("\\", "/") + "\n",
                   encoding="utf-8")
    cfg = load_config(str(yml))
    assert cfg.port == 7429 and cfg.host == "127.0.0.1"
    assert cfg.soma.robot.url == "http://10.0.0.5:8080" and cfg.soma.robot.resolve() == "from-a-file"
    assert cfg.soma.voice.url == "http://127.0.0.1:7480"


def test_a_rotated_token_is_picked_up_from_its_file_without_a_restart(tmp_path):
    f = tmp_path / "control_token"
    f.write_text("old")
    seen = []

    def robot(request):
        seen.append(request.headers.get("X-StackChan-Token"))
        if request.headers.get("X-StackChan-Token") != "new":
            return httpx.Response(401, json={"error": "bad token"})
        return httpx.Response(200, json=STATUS)

    cfg = PsycheionConfig(server=ServerConfig(host="127.0.0.1", port=7429),
                          soma=SomaConfig(robot=Endpoint(url="http://bot:8080", token_file=str(f)),
                                          voice=Endpoint(url="http://voice:7480", token=VOICE_TOKEN)))
    app = create_app(cfg, robot_transport=httpx.MockTransport(robot), voice_transport=httpx.MockTransport(Body().voice),
                     run_buildups=False)
    with TestClient(app) as c:
        f.write_text("new")                  # the voice server rotated it
        r = c.get("/api/soma").json()
    assert r["robot"]["face"] == "studio" and seen == ["old", "new"]


def test_no_robot_set_up_says_so():
    cfg = PsycheionConfig(server=ServerConfig(host="127.0.0.1", port=7429),
                          soma=SomaConfig(robot=Endpoint(url=""), voice=Endpoint(url="http://voice:7480", token=VOICE_TOKEN)))
    with TestClient(create_app(cfg, voice_transport=httpx.MockTransport(Body().voice))) as c:
        r = c.get("/api/soma").json()
    assert r["robot"] is None and "set up yet" in r["robot_error"] and r["voice"]["ok"]
    assert load_config("does-not-exist.yaml").soma.robot.url == ""


def test_building_the_body_is_somas_not_ours():
    # Setting the robot up and its firmware live in SerenSoma's own page (8 Nov 2026):
    # Soma builds the body, Psycheion is its faces and its touch.
    with client(Body()) as c:
        paths = all_paths(c.app)
    assert not any(p.startswith(("/api/soma/setup", "/api/soma/card", "/api/soma/firmware")) for p in paths), paths


def test_a_button_in_the_feed_reads_as_one_and_never_counts_toward_a_buildup():
    # seren-soma 1.5.1.dev10 puts appendage buttons in the touch feed: {"kind": "button", "name", "edge"}.
    from seren_psycheion import buildups as bu
    assert "button" not in bu.HEAD_KINDS
    with client(Body()) as c:
        page = c.get("/viewer").text
    assert 'case "button": return `${e.name || "a button"}: `' in page
