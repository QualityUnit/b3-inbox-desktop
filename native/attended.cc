// One local, interactive desktop. No background service or privilege elevation.
#include "input/bridge.h"
#include <cstring>
#ifdef _WIN32
static bool foreignWindow(HWND w) {
  DWORD pid = 0;
  return w && GetWindowThreadProcessId(w, &pid) && pid && pid != GetCurrentProcessId();
}
bool b3::deliver(Event eventData, double x, double y) {
  const auto op = eventData.action;
  const auto key = eventData.key;
  auto mouse = [](DWORD flags, DWORD delta = 0) {
    INPUT e = {};
    e.type = INPUT_MOUSE;
    e.mi.dwFlags = flags;
    e.mi.mouseData = delta;
    return SendInput(1, &e, sizeof(INPUT)) == 1;
  };
  if (op == Release)
    return mouse(MOUSEEVENTF_LEFTUP);
  if (GetSystemMetrics(SM_CMONITORS) != 1 || !foreignWindow(GetForegroundWindow()))
    return false;
  for (int mod : {VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN, VK_SHIFT})
    if (GetAsyncKeyState(mod) & 0x8000)
      return false;
  if (op == Key) {
    const WORD keys[] = {VK_RETURN, VK_BACK, VK_TAB, VK_LEFT, VK_RIGHT, VK_DOWN, VK_UP, VK_DELETE};
    INPUT pair[2] = {};
    pair[0].type = INPUT_KEYBOARD;
    if (key <= 8)
      pair[0].ki.wVk = keys[key - 1];
    else {
      pair[0].ki.dwFlags = KEYEVENTF_UNICODE;
      pair[0].ki.wScan = static_cast<WORD>(key);
    }
    pair[1] = pair[0];
    pair[1].ki.dwFlags |= KEYEVENTF_KEYUP;
    return SendInput(2, pair, sizeof(INPUT)) == 2;
  }
  POINT p = {b3_input_pixel(x, GetSystemMetrics(SM_CXSCREEN)),
             b3_input_pixel(y, GetSystemMetrics(SM_CYSCREEN))};
  if (p.x < 0 || p.y < 0)
    return false;
  RECT work;
  if (!SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0) || !PtInRect(&work, p) ||
      !foreignWindow(GetAncestor(WindowFromPoint(p), GA_ROOT)) || !SetCursorPos(p.x, p.y))
    return false;
  if (op == Move || op == Drag)
    return true;
  if (op == Scroll)
    return mouse(MOUSEEVENTF_WHEEL, key == '+' ? WHEEL_DELTA : -WHEEL_DELTA);
  if (op == Down)
    return mouse(MOUSEEVENTF_LEFTDOWN);
  return op == Up && mouse(MOUSEEVENTF_LEFTUP);
}
#else
#include <X11/Xlib.h>
#include <X11/Xatom.h>
#include <X11/keysym.h>
#include <X11/XKBlib.h>
#include <X11/extensions/XTest.h>
#include <X11/extensions/scrnsaver.h>
#include <unistd.h>
#include <cstdlib>
bool b3::deliver(Event eventData, double x, double y) {
  const auto op = eventData.action;
  const auto key = eventData.key;
  const char *session = getenv("XDG_SESSION_TYPE");
  if (!session || strcmp(session, "x11") || getenv("WAYLAND_DISPLAY") || getuid() == 0)
    return false;
  static Display *d = XOpenDisplay(nullptr);
  if (!d)
    return false;
  const int screen = DefaultScreen(d);
  const Window root = RootWindow(d, screen);
  int a, b, c, f;
  if (!XTestQueryExtension(d, &a, &b, &c, &f))
    return false;
  auto button = [&](int n, bool down) { return XTestFakeButtonEvent(d, n, down, CurrentTime) && XFlush(d); };
  if (op == Release)
    return button(1, false);
  XScreenSaverInfo saver{};
  if (!XScreenSaverQueryInfo(d, root, &saver) || saver.state != ScreenSaverOff)
    return false;
  auto prop = [&](Window w, const char *name, Atom type) {
    Atom got;
    int bits;
    unsigned long count, left;
    unsigned char *buf = nullptr;
    unsigned long value = 0;
    if (XGetWindowProperty(d, w, XInternAtom(d, name, False), 0, 1, False, type, &got, &bits, &count, &left,
                           &buf) == Success &&
        buf && got == type && count == 1 && bits == 32)
      value = *(unsigned long *)buf;
    if (buf)
      XFree(buf);
    return value;
  };
  const Window front = prop(root, "_NET_ACTIVE_WINDOW", XA_WINDOW);
  if (!front)
    return false;
  const auto pid = prop(front, "_NET_WM_PID", XA_CARDINAL);
  if (!pid || pid == (unsigned long)getpid())
    return false;
  Window dest, child;
  int rx, ry, wx, wy;
  unsigned mask;
  if (!XQueryPointer(d, root, &dest, &child, &rx, &ry, &wx, &wy, &mask) ||
      (mask & (ShiftMask | ControlMask | Mod1Mask | Mod4Mask | Mod5Mask)))
    return false;
  if (op == Key) {
    const KeySym keys[] = {XK_Return, XK_BackSpace, XK_Tab, XK_Left, XK_Right, XK_Down, XK_Up, XK_Delete};
    if (key > 126)
      return false;
    KeySym sym = key <= 8 ? keys[key - 1] : key;
    XkbStateRec state{};
    if (XkbGetState(d, XkbUseCoreKbd, &state) != Success)
      return false;
    KeyCode code = XKeysymToKeycode(d, sym), shift = XKeysymToKeycode(d, XK_Shift_L);
    if (!code || !shift)
      return false;
    bool upper = XkbKeycodeToKeysym(d, code, state.group, 0) != sym;
    if (upper && XkbKeycodeToKeysym(d, code, state.group, 1) != sym)
      return false;
    if (upper)
      XTestFakeKeyEvent(d, shift, True, 0);
    int ok = XTestFakeKeyEvent(d, code, True, 0);
    ok &= XTestFakeKeyEvent(d, code, False, 0);
    if (upper)
      XTestFakeKeyEvent(d, shift, False, 0);
    XFlush(d);
    return ok;
  }
  int px = b3_input_pixel(x, DisplayWidth(d, screen)), py = b3_input_pixel(y, DisplayHeight(d, screen));
  if (px < 0 || py < 0)
    return false;
  // Restrict input to the foreground client's visible content, never the consent strip.
  Window w = root;
  for (int i = 0; i < 16 && w != front; i++) {
    if (!XTranslateCoordinates(d, root, w, px, py, &wx, &wy, &child) || !child)
      return false;
    w = child;
  }
  if (w != front || !XTestFakeMotionEvent(d, screen, px, py, 0))
    return false;
  if (op == Move || op == Drag)
    return XFlush(d);
  if (op == Scroll) {
    int n = key == '+' ? 4 : 5;
    return button(n, true) && button(n, false);
  }
  if (op == Down)
    return button(1, true);
  return op == Up && button(1, false);
}
#endif
