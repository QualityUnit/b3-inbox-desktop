from pathlib import Path
import runpy, unittest, time
from unittest.mock import patch
m = runpy.run_path(str(Path(__file__).resolve().parents[1]/'native'/'wayland.py'))
Desktop, GLib, Gst, Xdp = [m[x] for x in ('Desktop','GLib','Gst','Xdp')]

class Session:
    def __init__(self):
        self.events=[]
        self.devices=Xdp.DeviceType.POINTER
        self.streams=[(27,{'source_type':GLib.Variant('u',1),'size':GLib.Variant('(ii)',(1280,720))})]
    def get_streams(self):return GLib.Variant('a(ua{sv})',self.streams)
    def get_devices(self):return self.devices
    def __getattr__(self,name):return lambda *args:self.events.append((name,*args))

class Tests(unittest.TestCase):
    def setUp(self):
        self.s=Session()
        self.d=Desktop(self.s)
    def test_scope(self):
        for bad in [[],self.s.streams*2,[(12,{'source_type':GLib.Variant('u',2)})]]:
            self.s.streams=bad
            with self.assertRaises(ValueError):Desktop(self.s)
    def test_consent(self):
        with self.assertRaises(ValueError):self.d.command(['down',0,0,''])
        with self.assertRaises(ValueError):self.d.command(['grant',0,0,'keyboard'])
        self.d.command(['grant',0,0,'pointer'])
        with self.assertRaises(ValueError):self.d.command(['key',0,0,'Enter'])
        self.d.command(['down',1,1,''])
        self.assertEqual(self.s.events[0],('pointer_position',27,1279,719))
        self.d.command(['stop',0,0,''])
        self.assertEqual(self.s.events[-1],('pointer_button',272,Xdp.ButtonState.RELEASED))
        with self.assertRaises(ValueError):self.d.command(['move',0,0,''])
    def test_expiry(self):
        self.s.devices |= Xdp.DeviceType.KEYBOARD
        d=Desktop(self.s)
        d.command(['grant',0,0,'keyboard'])
        d.command(['key',0,0,'A'])
        self.assertEqual(self.s.events[-1],('keyboard_key',True,65,Xdp.KeyState.RELEASED))
        d.last-=4
        with self.assertRaises(ValueError):d.command(['pulse',0,0,''])
        d.command(['grant',0,0,'pointer'])
        d.expires-=301
        with self.assertRaises(ValueError):d.command(['move',0,0,''])
    def test_pipeline(self):
        Gst.init(None)
        for name in ['pipewiresrc','jpegenc','appsink']:self.assertTrue(Gst.ElementFactory.find(name))
        loop=GLib.MainLoop()
        class FakePortal:
            def create_remote_desktop_session(self,*args):
                GLib.idle_add(args[-2],self,None)
            def create_remote_desktop_session_finish(other,result):return self.s
        self.s.start=lambda parent,cancel,callback,data: GLib.idle_add(callback,self.s,None)
        self.s.start_finish=lambda result:True
        self.s.open_pipewire_remote=lambda:9
        parser=Gst.parse_launch
        def factory(desc):
            pipeline=parser(desc)
            src=pipeline.get_by_name('source')
            src.set_property('fd',9)
            src.set_property('path','27')
            fake=parser(desc.replace('pipewiresrc name=source do-timestamp=true','videotestsrc num-buffers=3'))
            class Adapter:
                def get_by_name(self,name):
                    if name=='source':
                        from unittest.mock import Mock
                        return Mock()
                    return fake.get_by_name(name)
                def __getattr__(self,name):return getattr(fake,name)
            return Adapter()
        import io,sys
        buf=io.BytesIO()
        with patch.object(Xdp.Portal,'new',return_value=FakePortal()),patch.object(Gst,'parse_launch',factory),patch.object(GLib,'io_add_watch',side_effect=lambda *args:GLib.timeout_add(2000,lambda:False)),patch.object(sys,'stdout',io.TextIOWrapper(buf,write_through=True)) as output:
            m['main']()
            raw=buf.getvalue()
        self.assertEqual(raw[:1],b'P')
        self.assertEqual(raw[5:7],b'\xff\xd8')
        self.assertGreater(int.from_bytes(raw[1:5],'big'),100)
unittest.main()
