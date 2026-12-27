// Adapted from QwenAudio/qwen-audio-agent 399fda96, Apache-2.0.
// Kit: track physical input independently of inference and validate the target before posting.
#include <Foundation/Foundation.h>
#include <AppKit/AppKit.h>
#include <ApplicationServices/ApplicationServices.h>
#include <node_api.h>
#include <vector>
#include <string>

static napi_value post(napi_env env, napi_callback_info info) {
  size_t n = 6;
  napi_value args[6], result;
  napi_get_cb_info(env, info, &n, args, nullptr, nullptr);
  int32_t v[5] = {};
  for (size_t i=0; i<5 && i<n; ++i) {
    if (napi_get_value_int32(env,args[i],&v[i]) != napi_ok) {
      napi_throw_type_error(env,nullptr,"Invalid input parameter"); return nullptr;
    }
  }
  if (!n || !v[0] || v[0]==-1) {
    napi_get_boolean(env, v[0]==-1 ? CGRequestPostEventAccess() : CGPreflightPostEventAccess(), &result);
    return result;
  }
  CGEventRef e = nullptr;
  switch (v[0]) {
    case 1: case 2: case 3: case 4: {
      const CGEventType kinds[][3] = {
        {kCGEventMouseMoved,kCGEventMouseMoved,kCGEventMouseMoved},
        {kCGEventLeftMouseDown,kCGEventRightMouseDown,kCGEventOtherMouseDown},
        {kCGEventLeftMouseUp,kCGEventRightMouseUp,kCGEventOtherMouseUp},
        {kCGEventLeftMouseDragged,kCGEventRightMouseDragged,kCGEventOtherMouseDragged}
      };
      if (v[3]<0 || v[3]>2) break;
      e=CGEventCreateMouseEvent(nullptr,kinds[v[0]-1][v[3]],CGPointMake(v[1],v[2]),CGMouseButton(v[3]));
      if (e && v[4]) CGEventSetIntegerValueField(e,kCGMouseEventClickState,v[4]);
      break;
    }
    case 5: e=CGEventCreateScrollWheelEvent(nullptr,kCGScrollEventUnitPixel,2,-v[2],-v[1]); break;
    case 6: case 7:
      e=CGEventCreateKeyboardEvent(nullptr,CGKeyCode(v[1]),v[0]==6);
      if (e) CGEventSetFlags(e,CGEventFlags(v[2]));
      if (e && n==6) {
        char16_t text[32];
        size_t length=0;
        napi_get_value_string_utf16(env,args[5],text,32,&length);
        CGEventKeyboardSetUnicodeString(e,length,reinterpret_cast<UniChar*>(text));
      }
      break;
  }
  if (!e) { napi_throw_error(env,nullptr,"Could not create input event"); return nullptr; }
  CGEventSetIntegerValueField(e,kCGEventSourceUserData,0x4b495453);
  CGEventPost(kCGHIDEventTap,e);
  CFRelease(e);
  napi_get_undefined(env,&result);
  return result;
}
static CFMachPortRef tap=nullptr;
static CFRunLoopSourceRef source=nullptr;
static unsigned int generation=0;
static CGEventRef monitor(CGEventTapProxy,CGEventType type,CGEventRef event,void*) {
  if(type==kCGEventTapDisabledByTimeout || type==kCGEventTapDisabledByUserInput ||
     !event || CGEventGetIntegerValueField(event,kCGEventSourceUserData)!=0x4b495453) ++generation;
  return event;
}
static napi_value watch(napi_env env,napi_callback_info info){
  size_t n=1; napi_value arg,r; bool on=false;
  napi_get_cb_info(env,info,&n,&arg,nullptr,nullptr);
  if(n) napi_get_value_bool(env,arg,&on);
  if(tap && !on){
    CFRunLoopRemoveSource(CFRunLoopGetMain(),source,kCFRunLoopCommonModes);
    CFRelease(source);CFMachPortInvalidate(tap);CFRelease(tap);tap=nullptr;
  }
  if(!tap && on){
    CGEventMask mask=0;
    for(auto k:{kCGEventMouseMoved,kCGEventLeftMouseDown,kCGEventRightMouseDown,kCGEventOtherMouseDown,
                kCGEventLeftMouseDragged,kCGEventRightMouseDragged,kCGEventKeyDown,kCGEventFlagsChanged,kCGEventScrollWheel})
      mask|=CGEventMaskBit(k);
    tap=CGEventTapCreate(kCGSessionEventTap,kCGHeadInsertEventTap,kCGEventTapOptionListenOnly,mask,monitor,nullptr);
    if(tap){
      source=CFMachPortCreateRunLoopSource(nullptr,tap,0);
      CFRunLoopAddSource(CFRunLoopGetMain(),source,kCFRunLoopCommonModes);
    }
  }
  napi_create_int64(env,tap && CGEventTapIsEnabled(tap)?(int64_t)generation:-1,&r);
  return r;
}
// A composited layer can cover the display without accepting mouse events.
// Require the system hit test to resolve to the very same focused window.
static bool hitsWindow(CGPoint point, pid_t owner, CFTypeRef focused) {
  AXUIElementRef system = AXUIElementCreateSystemWide(), hit = nullptr;
  CFTypeRef window = nullptr;
  pid_t pid = 0;
  bool ok = AXUIElementCopyElementAtPosition(system, point.x, point.y, &hit) == kAXErrorSuccess
    && hit && AXUIElementGetPid(hit, &pid) == kAXErrorSuccess && pid == owner
    && (CFEqual(hit, focused) ||
        (AXUIElementCopyAttributeValue(hit, kAXWindowAttribute, &window) == kAXErrorSuccess
          && window && CFEqual(window, focused)));
  if (window) CFRelease(window);
  if (hit) CFRelease(hit);
  CFRelease(system);
  return ok;
}

// Query only the selected window, including minimized windows and other Spaces.
// A hidden window can disappear from the on-screen bounds query without closing.
static napi_value windowExists(napi_env env, napi_callback_info info) {
  size_t n = 1;
  napi_value arg, result;
  uint32_t id = 0;
  napi_get_cb_info(env, info, &n, &arg, nullptr, nullptr);
  if (!n || napi_get_value_uint32(env, arg, &id) != napi_ok || !id) {
    napi_throw_type_error(env, nullptr, "Invalid window id");
    return nullptr;
  }
  auto windows = CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, id);
  napi_get_boolean(env, windows && CFArrayGetCount(windows) > 0, &result);
  if (windows) CFRelease(windows);
  return result;
}

// Window numbers are public CGWindowIDs, not renderer-provided screen coordinates.
static napi_value bounds(napi_env env,napi_callback_info info){
 @autoreleasepool {
  size_t n=3; napi_value args[3],r;
  napi_get_cb_info(env,info,&n,args,nullptr,nullptr);
  int32_t v[3]={};
  for(size_t i=0;i<n;++i) napi_get_value_int32(env,args[i],&v[i]);
  napi_get_null(env,&r);
  NSArray *list=CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly,kCGNullWindowID));
  pid_t front=NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
  bool first=true;
  for(NSDictionary *w in (NSArray*)list){
    CGRect b;
    if(!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)w[@"kCGWindowBounds"],&b) || [w[@"kCGWindowAlpha"] doubleValue]<=0)continue;
    int layer=[w[@"kCGWindowLayer"] intValue];
    if(layer<0)continue;
    bool target=v[0]==0 ? (layer==0 && first) : [w[@"kCGWindowNumber"] intValue]==v[0];
    if(n==2 && v[1]==1 && target){
      pid_t pid=[w[@"kCGWindowOwnerPID"] intValue];
      NSRunningApplication *app=[NSRunningApplication runningApplicationWithProcessIdentifier:pid];
      [app activateWithOptions:0];
      return r;
    }
    if(!target){if(layer==0)first=false;continue;}
    if(n>=2 && ([w[@"kCGWindowOwnerPID"] intValue]!=front || !first || layer!=0))return r;
    if(n==3 && !CGRectContainsPoint(b,CGPointMake(v[1],v[2])))return r;
    if(n>=2){
      AXUIElementRef app=AXUIElementCreateApplication(front);
      CFTypeRef win=nullptr,p=nullptr,s=nullptr; CGPoint pos;CGSize size;
      bool ok=AXUIElementCopyAttributeValue(app,kAXFocusedWindowAttribute,&win)==kAXErrorSuccess
        && AXUIElementCopyAttributeValue((AXUIElementRef)win,kAXPositionAttribute,&p)==kAXErrorSuccess
        && AXUIElementCopyAttributeValue((AXUIElementRef)win,kAXSizeAttribute,&s)==kAXErrorSuccess
        && AXValueGetValue((AXValueRef)p,kAXValueTypeCGPoint,&pos)
        && AXValueGetValue((AXValueRef)s,kAXValueTypeCGSize,&size)
        && CGRectEqualToRect(b,CGRectMake(pos.x,pos.y,size.width,size.height))
        && (n!=3 || hitsWindow(CGPointMake(v[1],v[2]), front, win));
      if(p)CFRelease(p); if(s)CFRelease(s);if(win)CFRelease(win);CFRelease(app);
      if(!ok)return r;
    }
    napi_create_array_with_length(env,4,&r);int i=0;
    for(double d:{b.origin.x,b.origin.y,b.size.width,b.size.height}){
      napi_value x;napi_create_double(env,d,&x);napi_set_element(env,r,i++,x);
    }
    return r;
  }
  return r;
 }
}
NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env,"post",NAPI_AUTO_LENGTH,post,nullptr,&fn);
  napi_value monitorFn,rectFn,existsFn;
  napi_create_function(env,"watch",NAPI_AUTO_LENGTH,watch,nullptr,&monitorFn);
  napi_create_function(env,"bounds",NAPI_AUTO_LENGTH,bounds,nullptr,&rectFn);
  napi_create_function(env,"windowExists",NAPI_AUTO_LENGTH,windowExists,nullptr,&existsFn);
  napi_set_named_property(env,fn,"watch",monitorFn);
  napi_set_named_property(env,fn,"bounds",rectFn);
  napi_set_named_property(env,fn,"windowExists",existsFn);
  return fn;
}
