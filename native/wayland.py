"""One portal session owns the video node and all input. No restore token."""
import json

import os
import signal
import struct
import sys
import time

import gi
gi.require_version("Xdp", "1.0")
gi.require_version("Gst", "1.0")
from gi.repository import GLib, Gst, Xdp

KEYS = dict(Enter=0xff0d, Backspace=0xff08, Tab=0xff09, Delete=0xffff,
            ArrowLeft=0xff51, ArrowUp=0xff52, ArrowRight=0xff53, ArrowDown=0xff54)


class Desktop:
    def __init__(self, session):
        self.session = session
        streams = session.get_streams().unpack()
        if len(streams) != 1:
            raise ValueError()
        self.node, properties = streams[0]
        if properties.get("source_type") != int(Xdp.OutputType.MONITOR):
            raise ValueError()
        self.w, self.h = properties["size"]
        if not (0 < self.w <= 32768 and 0 < self.h <= 32768):
            raise ValueError()
        devices = session.get_devices()
        if not devices & Xdp.DeviceType.POINTER:
            raise ValueError()
        self.keyboard = bool(devices & Xdp.DeviceType.KEYBOARD)
        self.down = False
        self.expires = self.last = 0
        self.access = None

    def stop(self):
        self.access = None
        if self.down:
            self.down = False
            self.session.pointer_button(272, Xdp.ButtonState.RELEASED)

    def check(self):
        if time.monotonic() >= self.expires or time.monotonic() - self.last > 3.5:
            self.stop()
        return True

    def command(self, data):
        op, x, y, key = data
        s = self.session
        if op == "grant":
            self.stop()
            if key != "pointer" and not (self.keyboard and key == "keyboard"):
                raise ValueError()
            self.access = key
            self.last = time.monotonic()
            self.expires = self.last + 300
            return
        if op in ("release", "stop"):
            self.stop()
            return
        self.check()
        if not self.access:
            raise ValueError()
        if op == "pulse":
            self.last = time.monotonic()
            return
        if op == "key":
            if self.access != "keyboard":
                raise ValueError()
            code = KEYS.get(key)
            if code is None:
                if len(key) != 1 or not key.isprintable():
                    raise ValueError()
                code = ord(key)
                if code > 255:
                    code |= 0x01000000
            s.keyboard_key(True, code, Xdp.KeyState.PRESSED)
            s.keyboard_key(True, code, Xdp.KeyState.RELEASED)
            return
        if op not in ("move", "drag", "down", "up", "scroll") or not (0 <= x <= 1 and 0 <= y <= 1):
            raise ValueError()
        s.pointer_position(self.node, x*(self.w-1), y*(self.h-1))
        if op == "scroll":
            s.pointer_axis_discrete(Xdp.DiscreteAxis.VERTICAL_SCROLL, -1 if key == "+" else 1)
        if op in ("down", "up"):
            if self.down == (op == "down"):
                raise ValueError()
            self.down = op == "down"
            s.pointer_button(272, Xdp.ButtonState.PRESSED if self.down else Xdp.ButtonState.RELEASED)


def main():
    if os.getuid() == 0 or os.getenv("XDG_SESSION_TYPE") != "wayland":
        return 1
    Gst.init(None)
    portal = Xdp.Portal.new()
    loop = GLib.MainLoop()
    session = desktop = pipeline = None
    pending = b""
    def end(*_):
        loop.quit()
        return False

    def command(fd, flags):
        nonlocal pending
        if flags & (GLib.IO_HUP | GLib.IO_ERR):
            return end()
        try:
            block = os.read(fd, 4096)
            if not block or not desktop:
                return end()
            pending += block
            while b"\n" in pending:
                line, pending = pending.split(b"\n", 1)
                desktop.command(json.loads(line))
            if len(pending) > 512:
                return end()
            return True
        except Exception:
            return end()

    def frame(sink):
        sample = sink.emit("pull-sample")
        buf = sample.get_buffer()
        size = buf.get_size()
        if not 0 < size <= 2097152:
            return Gst.FlowReturn.ERROR
        try:
            sys.stdout.buffer.write(struct.pack(">I", size) + buf.extract_dup(0, size))
            sys.stdout.buffer.flush()
            return Gst.FlowReturn.OK
        except OSError:
            return Gst.FlowReturn.ERROR

    def started(obj, result, *_):
        nonlocal pipeline, desktop
        try:
            if not obj.start_finish(result):
                return end()
            desktop = Desktop(obj)
            fd = obj.open_pipewire_remote()
            if fd < 0:
                return end()
            pipeline = Gst.parse_launch(
                "pipewiresrc name=source do-timestamp=true ! queue max-size-buffers=1 leaky=downstream ! "
                "videorate ! video/x-raw,framerate=12/1 ! videoconvert ! videoscale ! "
                "video/x-raw,format=I420,width=(int)[1,1920],height=(int)[1,1080] ! "
                "jpegenc quality=78 ! appsink name=out emit-signals=true sync=false max-buffers=1 drop=true")
            src = pipeline.get_by_name("source")
            src.set_property("fd", fd)
            src.set_property("path", str(desktop.node))
            pipeline.get_by_name("out").connect("new-sample", frame)
            bus = pipeline.get_bus()
            bus.add_signal_watch()
            bus.connect("message::error", end)
            bus.connect("message::eos", end)
            GLib.timeout_add(200, desktop.check)
            sys.stdout.buffer.write(b"K" if desktop.keyboard else b"P")
            sys.stdout.buffer.flush()
            if pipeline.set_state(Gst.State.PLAYING) == Gst.StateChangeReturn.FAILURE:
                return end()
        except Exception:
            return end()

    def created(obj, result, *_):
        nonlocal session
        try:
            session = obj.create_remote_desktop_session_finish(result)
            session.connect("closed", end)
            session.start(None, None, started, None)
        except Exception:
            return end()

    GLib.unix_signal_add(GLib.PRIORITY_HIGH, signal.SIGTERM, end)
    GLib.io_add_watch(0, GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP | GLib.IO_ERR, command)
    portal.create_remote_desktop_session(
        Xdp.DeviceType.KEYBOARD | Xdp.DeviceType.POINTER, Xdp.OutputType.MONITOR,
        Xdp.RemoteDesktopFlags.NONE, Xdp.CursorMode.EMBEDDED, None, created, None)
    try:
        loop.run()
    finally:
        if desktop:
            desktop.stop()
        if session:
            session.close()
        if pipeline:
            pipeline.set_state(Gst.State.NULL)


if __name__ == "__main__":
    sys.exit(main())
