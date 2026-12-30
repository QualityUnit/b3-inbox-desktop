#pragma once
#include <node_api.h>
#include <cstdint>
#include <string_view>
#include <algorithm>
#ifdef _WIN32
#include <windows.h>
// Resolve Node-API from the Electron host, avoiding a version-specific import library.
#define B3_API(name)                                                                                         \
  auto name = reinterpret_cast<decltype(&::name)>(GetProcAddress(GetModuleHandleW(nullptr), #name));         \
  if (!name)                                                                                                 \
  return nullptr
#else
#define B3_API(name)
#endif

namespace b3 {
enum Action : uint32_t { Invalid = 0, Move, Drag, Down, Up, Release, Scroll, Key };
struct Request {
  char op[8];
  char16_t key[10];
  double x, y;
};
struct Event {
  uint32_t action, key;
};
static_assert(offsetof(Request, x) == 32 && sizeof(Request) == 48 && sizeof(Event) == 8);
#ifdef B3_RUST_INPUT
extern "C" Event b3_input_decode(Request);
extern "C" int32_t b3_input_pixel(double, int32_t);
#else
// The same restricted input vocabulary for toolchain-free builds.
inline Event b3_input_decode(Request req) {
  if (!(req.x >= 0 && req.x <= 1 && req.y >= 0 && req.y <= 1))
    return {};
  const std::string_view op(req.op, std::find(req.op, req.op + 8, 0) - req.op);
  const std::u16string_view key(req.key, std::find(req.key, req.key + 10, 0) - req.key);
  if (op == "key") {
    constexpr std::u16string_view names[] = {u"Enter",      u"Backspace", u"Tab",     u"ArrowLeft",
                                             u"ArrowRight", u"ArrowDown", u"ArrowUp", u"Delete"};
    for (uint32_t i = 0; i < 8; i++)
      if (key == names[i])
        return {Key, i + 1};
    if (key.size() == 1 && key[0] >= 32 && !(key[0] >= 127 && key[0] < 160) &&
        !(key[0] >= 0xd800 && key[0] <= 0xdfff))
      return {Key, key[0]};
  } else if (op == "scroll" && (key == u"+" || key == u"-"))
    return {Scroll, key[0]};
  else if (key.empty()) {
    if (op == "move")
      return {Move, 0};
    if (op == "drag")
      return {Drag, 0};
    if (op == "down")
      return {Down, 0};
    if (op == "up")
      return {Up, 0};
    if (op == "release")
      return {Release, 0};
  }
  return {};
}
inline int32_t b3_input_pixel(double unit, int32_t size) {
  if (size <= 0 || !(unit >= 0 && unit <= 1))
    return -1;
  return static_cast<int32_t>(unit * (size - 1) + 0.5);
}
#endif
// All OS access remains behind this final local check.
static bool deliver(Event, double, double);
static napi_value input(napi_env env, napi_callback_info info) {
  B3_API(napi_get_cb_info);
  B3_API(napi_get_value_string_utf8);
  B3_API(napi_get_value_double);
  B3_API(napi_get_value_string_utf16);
  B3_API(napi_get_boolean);
  size_t argc = 5, n = 0, k = 0;
  napi_value argv[5], result;
  Request req{};
  // Count an extra unit before the terminator so long strings never match by truncation.
  char op[10] = {};
  char16_t key[12] = {};
  bool ok = false;
  if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) == napi_ok && argc == 4 &&
      napi_get_value_string_utf8(env, argv[0], op, sizeof(op), &n) == napi_ok && n <= 8 &&
      napi_get_value_double(env, argv[1], &req.x) == napi_ok &&
      napi_get_value_double(env, argv[2], &req.y) == napi_ok &&
      napi_get_value_string_utf16(env, argv[3], key, 12, &k) == napi_ok && k <= 10 &&
      std::find(op, op + n, 0) == op + n && std::find(key, key + k, 0) == key + k) {
    std::copy_n(op, n, req.op);
    std::copy_n(key, k, req.key);
    const auto event = b3_input_decode(req);
    // Fail closed if a mismatched native object would index outside an OS key table.
    if (event.action >= Move && event.action <= Key &&
        (event.action != Key ||
         (event.key >= 1 && (event.key <= 8 || (event.key >= 32 && event.key <= 65535)))))
      ok = deliver(event, req.x, req.y);
  }
  if (napi_get_boolean(env, ok, &result) != napi_ok)
    return nullptr;
  return result;
}
} // namespace b3
NAPI_MODULE_INIT() {
  B3_API(napi_create_function);
  napi_value fn;
  if (napi_create_function(env, "input", NAPI_AUTO_LENGTH, b3::input, nullptr, &fn) != napi_ok)
    return nullptr;
  return fn;
}
