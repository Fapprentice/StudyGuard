"""One explicitly requested native badge action. No discovery scans, timers or uploads."""
import base64
import ipaddress
import json
import re
import sys
from pathlib import Path

APPS = {0, 1, 3, 5, 6, 12, 13, 17, 19, 20, 21, 22, 23}
ACTIONS = {"default", "studyguard", "pomodoro", "none"}
ERR = {"busy", "conflict", "storage_unavailable", "device_offline", "upgrade_required", "unsupported_op", "invalid_settings", "pair_first"}


def require(condition, name):
    if not condition:
        raise ValueError(name)


def checked(raw):
    require(isinstance(raw, dict) and raw.get("ok") is True,
            raw.get("error") if isinstance(raw, dict) and raw.get("error") in ERR else "device_unconfirmed")
    return raw


PROFILE_LIMITS = {"name": 31, "signature": 95, "city": 47}


def field_ok(key, text):
    return (isinstance(text, str) and all(c.isprintable() for c in text)
            and len(text.encode("utf-8")) <= PROFILE_LIMITS[key])


def profile_ok(value):
    return (isinstance(value, dict) and set(value) == {*PROFILE_LIMITS, "version"}
            and type(value["version"]) is int and 0 <= value["version"] <= 0xffffffff
            and all(field_ok(k, value[k]) for k in PROFILE_LIMITS))


def run(raw, store_for, connect):
    require(isinstance(raw, dict) and set(raw) == {"host", "did", "operation", "payload", "trustedLan"}, "invalid_request")
    host, did, op, data = (raw[k] for k in ("host", "did", "operation", "payload"))
    require(raw["trustedLan"] is True and isinstance(host, str) and bool(re.fullmatch("[0-9a-f]{12}", str(did))) and isinstance(data, dict), "trusted_lan_required")
    address = ipaddress.IPv4Address(host)
    require(any(address in ipaddress.ip_network(n) for n in ("10.0.0.0/8","172.16.0.0/12","192.168.0.0/16")), "invalid_identity")
    schema = {"keys_read": set(), "keys_save": {"up", "down", "expectedUp", "expectedDown"}, "pomo": {"verb"}, "open": {"app"}, "screen": set(), "profile_read": set(), "profile_save": {"confirm", "baseline", "changes"}}
    require(op in schema and set(data) == schema[op], "invalid_operation")
    if op == "keys_save":
        require(all(isinstance(v, str) and v in ACTIONS for v in data.values()), "invalid_settings")
    if op == "pomo":
        require(data["verb"] in ("query", "start", "pause", "resume", "reset"), "invalid_operation")
    if op == "open":
        require(type(data["app"]) is int and data["app"] in APPS, "invalid_app")
    if op == "profile_save":
        changes = data["changes"]
        require(data["confirm"] is True and profile_ok(data["baseline"])
                and isinstance(changes, dict) and bool(changes) and set(changes) <= set(PROFILE_LIMITS)
                and all(field_ok(k, v) and v != data["baseline"][k] for k, v in changes.items()), "invalid_profile")
    store = store_for(did)
    require(store is not None and bool(store.key_for(did)), "pair_first")
    client = connect(host, did, store)
    require(client is not None, "device_unconfirmed")

    def rpc(name, payload=None):
        return checked(client.rpc(name, payload, target_ip=host, retries=1))

    def keys():
        r = rpc("home_keys_get")
        require(r.get("up") in ACTIONS and r.get("down") in ACTIONS, "device_unconfirmed")
        return r["up"], r["down"]

    if op in ("profile_read", "profile_save"):
        def read_profile():
            reply = rpc("profile_get")
            value = {k: reply.get(k) for k in (*PROFILE_LIMITS, "version")}
            require(profile_ok(value), "profile_unverified")
            return value
        profile = read_profile()
        if op == "profile_save":
            require(profile == data["baseline"], "profile_changed")
            expected = {**profile, **data["changes"]}
            receipt = rpc("profile_set", data["changes"])
            profile = read_profile()
            require(type(receipt.get("version")) is int and receipt["version"] == profile["version"]
                    and all(profile[k] == expected[k] for k in PROFILE_LIMITS), "profile_unverified")
        return {"ok": True, "profile": profile}

    if op in ("keys_read", "keys_save"):
        up, down = keys()
        if op == "keys_save":
            require((up, down) == (data["expectedUp"], data["expectedDown"]), "read_again")
            if (up, down) != (data["up"], data["down"]):
                r = rpc("home_keys_set", {"up": data["up"], "down": data["down"]})
                require((r.get("up"), r.get("down")) == (data["up"], data["down"]), "device_unconfirmed")
                up, down = keys()
                require((up, down) == (data["up"], data["down"]), "device_unconfirmed")
        return {"ok": True, "up": up, "down": down}
    if op == "pomo":
        r = rpc("pomodoro", {"action": data["verb"]})
        require(all(type(r.get(k)) is int and r[k] >= 0 for k in ("status", "remaining", "phase")), "device_unconfirmed")
        return {"ok": True, **{k: r[k] for k in ("status", "remaining", "phase")}}
    if op == "open":
        rpc("app_open", {"app": data["app"]})
        return {"ok": True, "requested": data["app"]}
    png, meta = client.capture_wifi_screen(target_ip=host, automatic=False)
    require(meta.get("ok") and type(meta.get("expected")) is int and meta["expected"]>0 and meta.get("packets", 0) >= meta["expected"] and isinstance(png, bytes) and 0 < len(png) <= 300000 and png.startswith(bytes.fromhex("89504e470d0a1a0a")), "screen_incomplete")
    return {"ok": True, "image": base64.b64encode(png).decode("ascii")}


if __name__ == "__main__":
    try:
        root = Path(sys.argv[1])
        require(root.is_absolute(), "bridge_not_configured")
        sys.path.insert(0, str(root))
        from studio_todo_v3 import paired_store
        from studio_home_keys import open_paired
        raw = sys.stdin.buffer.read(8193)
        require(len(raw) <= 8192, "invalid_request")
        result = run(json.loads(raw), paired_store, open_paired)
    except Exception as exc:
        code = str(exc)
        result = {"ok": False, "error": code if isinstance(exc, ValueError) and re.fullmatch("[a-z_]{1,65}", code) else "device_unconfirmed"}
    print(json.dumps(result, separators=(",", ":")))