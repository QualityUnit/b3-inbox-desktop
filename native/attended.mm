// Local, attended input only. No listener, persistence, shell or clipboard access.
// Electron owns the grant and calls this adapter on its main thread.
#include <node_api.h>
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#include "input/bridge.h"

bool b3::deliver(Event eventData, double x, double y) {
  if (!AXIsProcessTrusted())
    return false;
  const auto op = eventData.action;
  const auto key = eventData.key;
  const auto display = CGMainDisplayID();
  const auto bounds = CGDisplayBounds(display);
  auto post = [](CGEventRef event) {
    if (!event)
      return false;
    CGEventSetFlags(event, 0);
    CGEventPost(kCGSessionEventTap, event);
    CFRelease(event);
    return true;
  };
  if (op == Release) {
    auto event = CGEventCreate(nullptr);
    if (!event)
      return false;
    const auto where = CGEventGetLocation(event);
    CFRelease(event);
    return post(CGEventCreateMouseEvent(nullptr, kCGEventLeftMouseUp, where, kCGMouseButtonLeft));
  }
  if ([NSApp isActive] || [NSScreen screens].count != 1)
    return false;
  // Do not operate the menu bar, Dock, or a b3.inbox window.
  if (op == Key) {
    const CGKeyCode codes[] = {36, 51, 48, 123, 124, 125, 126, 117};
    const UniChar character = static_cast<UniChar>(key);
    for (bool down : {true, false}) {
      auto event = CGEventCreateKeyboardEvent(nullptr, key <= 8 ? codes[key - 1] : 0, down);
      if (!event)
        return false;
      if (key > 8)
        CGEventKeyboardSetUnicodeString(event, 1, &character);
      if (!post(event))
        return false;
    }
    return true;
  }
  auto point = CGPointMake(b3_input_pixel(x, bounds.size.width), b3_input_pixel(y, bounds.size.height));
  if (point.x < 0 || point.y < 0)
    return false;
  const NSPoint local = NSMakePoint(point.x, bounds.size.height - point.y);
  if (!NSPointInRect(local, NSScreen.mainScreen.visibleFrame))
    return false;
  // Occluded b3.inbox windows must not mask the application in front.
  const NSInteger top = [NSWindow windowNumberAtPoint:local belowWindowWithWindowNumber:0];
  if (top <= 0 || [NSApp windowWithWindowNumber:top] != nil)
    return false;
  if (op == Scroll) {
    auto event = CGEventCreateScrollWheelEvent(nullptr, kCGScrollEventUnitLine, 1, key == '+' ? 3 : -3);
    if (!event)
      return false;
    CGEventSetLocation(event, point);
    return post(event);
  }
  CGEventType type;
  if (op == Move)
    type = kCGEventMouseMoved;
  else if (op == Drag)
    type = kCGEventLeftMouseDragged;
  else if (op == Down)
    type = kCGEventLeftMouseDown;
  else if (op == Up)
    type = kCGEventLeftMouseUp;
  else
    return false;
  return post(CGEventCreateMouseEvent(nullptr, type, point, kCGMouseButtonLeft));
}
