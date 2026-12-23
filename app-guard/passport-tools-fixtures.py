"""Synthetic one-shot fixture; never reads pairing, contacts a device or accesses user data."""
import importlib.util
import pathlib
import unittest
spec=importlib.util.spec_from_file_location("studio_native_tools",pathlib.Path(__file__).with_name("passport-tools.py"))
m=importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class Device:
    def __init__(self):
        self.ops=[]
        self.up,self.down="default","studyguard"
        self.incomplete=False
    def key_for(self,_):return b"T"*32
    def rpc(self,op,payload=None,**kw):
        assert kw=={"target_ip":"192.168.1.9","retries":1}
        self.ops.append((op,payload))
        if op=="home_keys_set":self.up,self.down=payload["up"],payload["down"]
        if op.startswith("home_keys_"):return {"ok":True,"up":self.up,"down":self.down}
        if op=="pomodoro":return {"ok":True,"remaining":1500,"phase":0,"status":1}
        if op=="app_open":return {"ok":True}
        raise AssertionError(op)
    def capture_wifi_screen(self,*,target_ip,automatic):
        assert target_ip=="192.168.1.9" and automatic is False
        return bytes.fromhex("89504e470d0a1a0a"),{"ok":True,"expected":160,"packets":159 if self.incomplete else 160}
class Cases(unittest.TestCase):
    def setUp(self):
        self.d=Device()
        self.val=lambda op,p,trust=True:m.run({"host":"192.168.1.9","did":"001122334455","operation":op,"payload":p,"trustedLan":trust},lambda _:self.d,lambda *args:self.d)
    def test_keys_stale_no_write(self):
        self.assertEqual(self.val("keys_read",{})["up"],"default")
        with self.assertRaisesRegex(ValueError,"read_again"):self.val("keys_save",{"up":"none","down":"default","expectedUp":"none","expectedDown":"none"})
        self.assertFalse(any(x[0]=="home_keys_set" for x in self.d.ops))
        self.assertEqual(self.val("keys_save",{"up":"none","down":"default","expectedUp":"default","expectedDown":"studyguard"})["up"],"none")
        self.assertEqual([x[0] for x in self.d.ops][-3:],["home_keys_get","home_keys_set","home_keys_get"])
    def test_no_monitor_and_no_removed_apps(self):
        for a in (2,9,11,18,997):
            with self.assertRaisesRegex(ValueError,"invalid_app"):self.val("open",{"app":a})
        with self.assertRaisesRegex(ValueError,"trusted_lan_required"):self.val("screen",{},False)
        with self.assertRaisesRegex(ValueError,"invalid_operation"):self.val("mic",{})
        self.assertEqual(self.d.ops,[]);self.assertEqual(self.val("open",{"app":22})["requested"],22)
    def test_pomodoro_and_one_frame(self):
        self.assertEqual(self.val("pomo",{"verb":"pause"})["remaining"],1500)
        self.assertEqual(self.d.ops,[("pomodoro",{"action":"pause"})]);self.assertTrue(self.val("screen",{})["image"])
        self.d.incomplete=True
        with self.assertRaisesRegex(ValueError,"screen_incomplete"):self.val("screen",{})
    def test_profile_subset_and_verified_receipt(self):
        original = {"name":"Demo", "city":"Test", "signature":"", "version":7}
        state = original.copy()
        def rpc(op, payload=None, **kw):
            self.assertEqual(kw, {"target_ip":"192.168.1.9","retries":1})
            self.d.ops.append((op,payload))
            if op == "profile_get": return {"ok":True, **state}
            self.assertEqual(op,"profile_set")
            self.assertEqual(payload, {"city":""})
            state.update(payload,version=8); return {"ok":True,"version":8}
        self.d.rpc=rpc
        self.assertEqual(self.val("profile_read",{})["profile"],original)
        patch={"baseline":original,"changes":{"city":""},"confirm":True}
        self.assertEqual(self.val("profile_save",patch)["profile"],state)
        self.assertEqual([o for o,_ in self.d.ops],["profile_get","profile_get","profile_set","profile_get"])
        with self.assertRaisesRegex(ValueError,"profile_changed"): self.val("profile_save",patch)
        self.assertEqual([o for o,_ in self.d.ops].count("profile_set"),1)
    def test_profile_invalid_values_fail_before_contact(self):
        baseline={"name":"A","city":"","signature":"","version":3}
        for changes in ({}, {"unknown":"x"},{"city":"\x00"},{"name":"测"*11},{"name":"A"}):
            with self.assertRaisesRegex(ValueError,"invalid_profile"): self.val("profile_save",{"confirm":True,"baseline":baseline,"changes":changes})
        with self.assertRaisesRegex(ValueError,"invalid_profile"): self.val("profile_save",{"confirm":False,"baseline":baseline,"changes":{"city":"B"}})
        self.assertEqual(self.d.ops,[])
    def test_profile_incomplete_or_mismatched_readback_is_not_a_receipt(self):
        base={"name":"A","city":"","signature":"","version":3}
        for after in ({"ok":False},{"ok":True,**base,"version":4},{"ok":True,**base,"name":"B","city":"changed","version":4},{"ok":True,**base,"name":"B","version":5}):
            replies=iter([{"ok":True,**base},{"ok":True,"version":4},after])
            self.d.rpc=lambda *args,**kw: next(replies)
            with self.assertRaises(ValueError):self.val("profile_save",{"confirm":True,"baseline":base,"changes":{"name":"B"}})
if __name__=="__main__":unittest.main()