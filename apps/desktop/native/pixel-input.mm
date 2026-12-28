// Adapted from QwenAudio/qwen-audio-agent 399fda96, Apache-2.0.
// Kit: validate the selected target and keyboard focus before posting.
#include <Foundation/Foundation.h>
#include <AppKit/AppKit.h>
#include <Carbon/Carbon.h>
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
  CGEventPost(kCGHIDEventTap,e);
  CFRelease(e);
  napi_get_undefined(env,&result);
  return result;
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

// Quartz can omit a minimized window from the visible list and can retain
// the ID of a closed window. Keep a reference only when the selected window
// has a unique accessibility match while visible. Never match by title.
static NSDictionary *windowInfo(CGWindowID id) {
  const void *value=reinterpret_cast<const void *>(static_cast<uintptr_t>(id));
  CFArrayRef ids=CFArrayCreate(nullptr,&value,1,nullptr);
  NSArray *windows=CFBridgingRelease(CGWindowListCreateDescriptionFromArray(ids));
  CFRelease(ids);
  NSDictionary *window=windows.firstObject;
  return [window[@"kCGWindowNumber"] unsignedIntValue]==id ? window : nil;
}

static CFArrayRef copyAppWindows(pid_t owner) {
  if(owner<=0)return nullptr;
  AXUIElementRef app=AXUIElementCreateApplication(owner);
  CFTypeRef windows=nullptr;
  AXUIElementCopyAttributeValue(app,kAXWindowsAttribute,&windows);
  CFRelease(app);
  if(windows && CFGetTypeID(windows)==CFArrayGetTypeID())return (CFArrayRef)windows;
  if(windows)CFRelease(windows);
  return nullptr;
}

static bool windowRect(AXUIElementRef window, CGRect *rect) {
  CFTypeRef p=nullptr,s=nullptr;
  bool ok=AXUIElementCopyAttributeValue(window,kAXPositionAttribute,&p)==kAXErrorSuccess &&
      AXUIElementCopyAttributeValue(window,kAXSizeAttribute,&s)==kAXErrorSuccess &&
      CFGetTypeID(p)==AXValueGetTypeID() && CFGetTypeID(s)==AXValueGetTypeID() &&
      AXValueGetValue((AXValueRef)p,kAXValueTypeCGPoint,&rect->origin) &&
      AXValueGetValue((AXValueRef)s,kAXValueTypeCGSize,&rect->size) && !CGRectIsEmpty(*rect);
  if(p)CFRelease(p);
  if(s)CFRelease(s);
  return ok;
}

struct SelectedWindow {
  CGWindowID number;
  pid_t owner;
  AXUIElementRef window;
};

static void releaseWindow(napi_env,void *data,void *) {
  auto target=static_cast<SelectedWindow *>(data);
  CFRelease(target->window);
  delete target;
}

static napi_value identifyWindow(napi_env env,napi_callback_info info) {
 @autoreleasepool {
  size_t n=1;
  napi_value arg,result;
  CGWindowID number=0;
  napi_get_null(env,&result);
  napi_get_cb_info(env,info,&n,&arg,nullptr,nullptr);
  if(!n || napi_get_value_uint32(env,arg,&number)!=napi_ok || !number)return result;
  NSDictionary *record=windowInfo(number);
  CGRect bounds;
  if(![record[@"kCGWindowIsOnscreen"] boolValue] ||
     !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)record[@"kCGWindowBounds"],&bounds))return result;
  pid_t owner=[record[@"kCGWindowOwnerPID"] intValue];
  CFArrayRef windows=copyAppWindows(owner);
  if(!windows)return result;
  AXUIElementRef match=nullptr;
  for(CFIndex i=0;i<CFArrayGetCount(windows);i++){
    AXUIElementRef candidate=(AXUIElementRef)CFArrayGetValueAtIndex(windows,i);
    CGRect rect;
    if(!windowRect(candidate,&rect) || !CGRectEqualToRect(rect,bounds))continue;
    if(match){match=nullptr;break;}
    match=candidate;
  }
  if(match) {
    auto target=new SelectedWindow{number,owner,(AXUIElementRef)CFRetain(match)};
    napi_value token;
    if(napi_create_external(env,target,releaseWindow,nullptr,&token)==napi_ok)result=token;
    else releaseWindow(env,target,nullptr);
  }
  CFRelease(windows);
  return result;
 }
}

static bool hiddenWindowExists(napi_env env,napi_value token,CGWindowID number) {
 @autoreleasepool {
  void *data=nullptr;
  if(napi_get_value_external(env,token,&data)!=napi_ok || !data)return false;
  auto target=static_cast<SelectedWindow *>(data);
  if(target->number!=number || [windowInfo(number)[@"kCGWindowOwnerPID"] intValue]!=target->owner)return false;
  CFArrayRef windows=copyAppWindows(target->owner);
  if(!windows)return false;
  bool found=CFArrayContainsValue(windows,CFRangeMake(0,CFArrayGetCount(windows)),target->window);
  CFRelease(windows);
  return found;
 }
}

static napi_value windowExists(napi_env env, napi_callback_info info) {
  size_t n = 2;
  napi_value args[2], result;
  uint32_t id = 0;
  napi_get_cb_info(env, info, &n, args, nullptr, nullptr);
  if (!n || napi_get_value_uint32(env, args[0], &id) != napi_ok || !id) {
    napi_throw_type_error(env, nullptr, "Invalid window id");
    return nullptr;
  }
  auto windows = CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow, id);
  bool found=windows && CFArrayGetCount(windows)>0;
  if (windows) CFRelease(windows);
  if(!found && n==2)found=hiddenWindowExists(env,args[1],id);
  napi_get_boolean(env,found,&result);
  return result;
}

// For keyboard input, a floating panel (e.g. a launcher) can
// own the focused control without being the first layer-zero window.
// Resolve the focused window, never the geometry of an unrelated window.
static bool focusedWindow(pid_t front, CGRect *out, pid_t *owner) {
  AXUIElementRef system=AXUIElementCreateSystemWide();
  CFTypeRef field=nullptr,window=nullptr;
  AXUIElementCopyAttributeValue(system,kAXFocusedUIElementAttribute,&field);
  CFRelease(system);
  pid_t fieldOwner=0;
  if(field) {
    AXUIElementGetPid((AXUIElementRef)field,&fieldOwner);
    AXUIElementCopyAttributeValue((AXUIElementRef)field,kAXWindowAttribute,&window);
    CFRelease(field);
  }
  if(!window && front>0 && (!fieldOwner || fieldOwner==front)) {
    AXUIElementRef app=AXUIElementCreateApplication(front);
    AXUIElementCopyAttributeValue(app,kAXFocusedWindowAttribute,&window);
    CFRelease(app);
  }
  if(!window) return false;
  AXUIElementRef win=(AXUIElementRef)window;
  bool valid=AXUIElementGetPid(win,owner)==kAXErrorSuccess && *owner>0 &&
      (!fieldOwner || fieldOwner==*owner) && windowRect(win,out);
  CFRelease(window);
  return valid;
}

static napi_value bounds(napi_env env,napi_callback_info info){
 @autoreleasepool {
  size_t n=3; napi_value args[3],r;
  napi_get_cb_info(env,info,&n,args,nullptr,nullptr);
  int32_t v[3]={};
  for(size_t i=0;i<n;++i) napi_get_value_int32(env,args[i],&v[i]);
  napi_get_null(env,&r);
  NSArray *list=CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly,kCGNullWindowID));
  pid_t front=NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
  const bool keyboard=n==2 && v[1]==0;
  const bool displayKey=keyboard && v[0]==0;
  CGRect focused=CGRectZero;
  pid_t owner=0;
  if(keyboard && !focusedWindow(front,&focused,&owner))return r;
  std::vector<CGRect> above;
  for(NSDictionary *w in (NSArray*)list){
    CGRect b;
    if(!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)w[@"kCGWindowBounds"],&b) || [w[@"kCGWindowAlpha"] doubleValue]<=0)continue;
    int layer=[w[@"kCGWindowLayer"] intValue];
    if(layer<0)continue;
    if(displayKey && ([w[@"kCGWindowOwnerPID"] intValue]!=owner || !CGRectEqualToRect(b,focused)))continue;
    bool target=displayKey || [w[@"kCGWindowNumber"] intValue]==v[0];
    if(n==2 && v[1]==1 && target){
      pid_t pid=[w[@"kCGWindowOwnerPID"] intValue];
      NSRunningApplication *app=[NSRunningApplication runningApplicationWithProcessIdentifier:pid];
      [app activateWithOptions:0];
      return r;
    }
    if(!target){
      if(n>=2 && layer==0)above.push_back(b);
      continue;
    }
    if(!displayKey && n>=2){
      if([w[@"kCGWindowOwnerPID"] intValue]!=front || layer!=0)return r;
      if(keyboard && (owner!=front || !CGRectEqualToRect(b,focused)))return r;
      // An unrelated panel may be the first layer-zero window. Only a
      // covered click or a fully covered window fails the geometry check.
      // Continue to require focused AX window identity and exact hit testing.
      for(CGRect other:above){
        if(CGRectContainsRect(other,b) || (n==3 && CGRectContainsPoint(other,CGPointMake(v[1],v[2]))))return r;
      }
    }
    if(n==3 && !CGRectContainsPoint(b,CGPointMake(v[1],v[2])))return r;
    if(!displayKey && n>=2){
      AXUIElementRef app=AXUIElementCreateApplication(front);
      CFTypeRef win=nullptr; CGRect rect;
      bool ok=AXUIElementCopyAttributeValue(app,kAXFocusedWindowAttribute,&win)==kAXErrorSuccess
        && windowRect((AXUIElementRef)win,&rect) && CGRectEqualToRect(b,rect)
        && (n!=3 || hitsWindow(CGPointMake(v[1],v[2]), front, win));
      if(win)CFRelease(win);CFRelease(app);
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
// A frame holds an opaque AX reference locally. Its non-enumerable ID is
// only a deduplication hint. Never read the field's value or title.
static void releaseKeyboardTarget(napi_env, void *field, void *) {
  CFRelease(field);
}

static napi_value keyboardTarget(napi_env env, napi_callback_info info) {
  size_t n=1;
  napi_value expected;
  napi_get_cb_info(env,info,&n,&expected,nullptr,nullptr);
  AXUIElementRef system=AXUIElementCreateSystemWide();
  CFTypeRef field=nullptr;
  pid_t pid=0;
  napi_value result;
  napi_get_null(env,&result);
  if(AXUIElementCopyAttributeValue(system,kAXFocusedUIElementAttribute,&field)==kAXErrorSuccess &&
     field && AXUIElementGetPid((AXUIElementRef)field,&pid)==kAXErrorSuccess && pid>0) {
    if (n) {
      // Match the actual AX element, including when two controls share a hash.
      void *observed=nullptr;
      if (napi_unwrap(env,expected,&observed)==napi_ok && observed && CFEqual(field,observed))
        result=expected;
    } else {
      std::string id=std::to_string(pid)+":"+std::to_string(CFHash(field));
      napi_value token,hint;
      if (napi_create_object(env,&token)==napi_ok &&
          napi_create_string_utf8(env,id.c_str(),id.size(),&hint)==napi_ok) {
        napi_property_descriptor property={"id",nullptr,nullptr,nullptr,nullptr,hint,napi_default,nullptr};
        if (napi_define_properties(env,token,1,&property)==napi_ok &&
            napi_wrap(env,token,const_cast<void *>(field),releaseKeyboardTarget,nullptr,nullptr)==napi_ok) {
          result=token;
          field=nullptr; // Released together with the last local reference.
        }
      }
    }
  }
  if(field) CFRelease(field);
  CFRelease(system);
  return result;
}

// macOS accepts non-exclusive registrations even if another app has an
// exclusive hotkey and will receive every press. Check on the main thread,
// release immediately, then let Electron own the normal registration.
static napi_value canRegisterTakeover(napi_env env, napi_callback_info) {
  EventHotKeyRef probe=nullptr;
  const EventHotKeyID id={'OAKT',1};
  bool available=[NSThread isMainThread] &&
      RegisterEventHotKey(kVK_Escape,cmdKey|shiftKey,id,GetApplicationEventTarget(),
                          kEventHotKeyExclusive,&probe)==noErr &&
      probe && UnregisterEventHotKey(probe)==noErr;
  napi_value result;
  napi_get_boolean(env,available,&result);
  return result;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env,"post",NAPI_AUTO_LENGTH,post,nullptr,&fn);
  napi_value shortcut;
  napi_create_function(env,"canRegisterTakeover",NAPI_AUTO_LENGTH,canRegisterTakeover,nullptr,&shortcut);
  napi_set_named_property(env,fn,"canRegisterTakeover",shortcut);
  napi_value rectFn,existsFn,focusFn;
  napi_value identifyFn;
  napi_create_function(env,"identifyWindow",NAPI_AUTO_LENGTH,identifyWindow,nullptr,&identifyFn);
  napi_set_named_property(env,fn,"identifyWindow",identifyFn);
  napi_create_function(env,"keyboardTarget",NAPI_AUTO_LENGTH,keyboardTarget,nullptr,&focusFn);
  napi_set_named_property(env,fn,"keyboardTarget",focusFn);
  napi_create_function(env,"bounds",NAPI_AUTO_LENGTH,bounds,nullptr,&rectFn);
  napi_create_function(env,"windowExists",NAPI_AUTO_LENGTH,windowExists,nullptr,&existsFn);
  napi_set_named_property(env,fn,"bounds",rectFn);
  napi_set_named_property(env,fn,"windowExists",existsFn);
  return fn;
}
