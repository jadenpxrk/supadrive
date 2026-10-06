#include <node_api.h>

#include <cstring>

#include "spotlight-window.h"

namespace {

void *NativeViewFromCallback(napi_env env, napi_callback_info info) {
  size_t argumentCount = 1;
  napi_value arguments[1];
  napi_get_cb_info(env, info, &argumentCount, arguments, nullptr, nullptr);
  if (argumentCount != 1) {
    napi_throw_type_error(env, nullptr, "Expected one native window handle.");
    return nullptr;
  }

  bool isBuffer = false;
  napi_is_buffer(env, arguments[0], &isBuffer);
  if (!isBuffer) {
    napi_throw_type_error(env, nullptr, "Expected an Electron native window handle Buffer.");
    return nullptr;
  }

  void *bufferData = nullptr;
  size_t bufferLength = 0;
  napi_get_buffer_info(env, arguments[0], &bufferData, &bufferLength);
  if (bufferLength < sizeof(void *)) {
    napi_throw_range_error(env, nullptr, "The native window handle is incomplete.");
    return nullptr;
  }

  void *nativeView = nullptr;
  std::memcpy(&nativeView, bufferData, sizeof(nativeView));
  return nativeView;
}

napi_value CallNativeBool(napi_env env, napi_callback_info info, bool (*fn)(void *)) {
  void *nativeView = NativeViewFromCallback(env, info);
  if (nativeView == nullptr) {
    return nullptr;
  }
  napi_value result;
  napi_get_boolean(env, fn(nativeView), &result);
  return result;
}

napi_value DisableWindowAnimation(napi_env env, napi_callback_info info) {
  return CallNativeBool(env, info, SupadriveDisableWindowAnimation);
}

napi_value ConfigureSpotlightPanel(napi_env env, napi_callback_info info) {
  return CallNativeBool(env, info, SupadriveConfigureSpotlightPanel);
}

napi_value PresentSpotlightPanel(napi_env env, napi_callback_info info) {
  return CallNativeBool(env, info, SupadrivePresentSpotlightPanel);
}

void ExportNativeBool(
    napi_env env,
    napi_value exports,
    const char *name,
    napi_callback callback) {
  napi_value fn;
  napi_create_function(env, name, NAPI_AUTO_LENGTH, callback, nullptr, &fn);
  napi_set_named_property(env, exports, name, fn);
}

}  // namespace

NAPI_MODULE_INIT() {
  ExportNativeBool(env, exports, "disableWindowAnimation", DisableWindowAnimation);
  ExportNativeBool(env, exports, "configureNonactivatingPanel", ConfigureSpotlightPanel);
  ExportNativeBool(env, exports, "presentWithoutActivating", PresentSpotlightPanel);
  return exports;
}
