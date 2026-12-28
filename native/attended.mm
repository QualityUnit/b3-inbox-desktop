// Local, attended input only. No listener, persistence, shell or clipboard access.
// Electron owns the grant and calls this adapter on its main thread.
#include <node_api.h>
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#include <cmath>
#include <cstring>
#include <string>

static napi_value input(napi_env env, napi_callback_info info) {
  napi_value args[4], result;
  size_t argc=4;
  auto finish=[&](bool ok){ napi_get_boolean(env,ok,&result); return result; };
  if(napi_get_cb_info(env,info,&argc,args,nullptr,nullptr)!=napi_ok || argc!=4 ||
     !AXIsProcessTrusted()) return finish(false);
  char op[20]={};
  double x=0,y=0;
  char16_t key[20]={};
  if(napi_get_value_string_utf8(env,args[0],op,sizeof(op),nullptr)!=napi_ok ||
     napi_get_value_double(env,args[1],&x)!=napi_ok || napi_get_value_double(env,args[2],&y)!=napi_ok ||
     napi_get_value_string_utf16(env,args[3],key,20,nullptr)!=napi_ok ||
     !std::isfinite(x) || !std::isfinite(y)) return finish(false);
  const auto display=CGMainDisplayID();
  const auto bounds=CGDisplayBounds(display);
  auto point=CGPointMake(round(x*(bounds.size.width-1)),round(y*(bounds.size.height-1)));
  auto post=[](CGEventRef event) {
    if(!event) return false;
    CGEventSetFlags(event,0);
    CGEventPost(kCGSessionEventTap,event);
    CFRelease(event);
    return true;
  };
  if(!strcmp(op,"release")) {
    auto event=CGEventCreate(nullptr);
    if(!event) return finish(false);
    const auto where=CGEventGetLocation(event);
    CFRelease(event);
    return finish(post(CGEventCreateMouseEvent(nullptr,kCGEventLeftMouseUp,where,kCGMouseButtonLeft)));
  }
  if([NSApp isActive] || [NSScreen screens].count!=1) return finish(false);
  // Do not operate the menu bar, Dock, or a b3.inbox window.
  if(!strcmp(op,"key")){
    const char16_t* names[]={u"Enter",u"Backspace",u"Tab",u"ArrowLeft",u"ArrowRight",u"ArrowDown",u"ArrowUp",u"Delete"};
    const CGKeyCode codes[]={36,51,48,123,124,125,126,117};
    int i=0;
    while(i<8 && std::char_traits<char16_t>::compare(key,names[i],std::char_traits<char16_t>::length(names[i])+1)!=0) i++;
    if(i==8 && (!key[0] || key[1] || key[0]<32)) return finish(false);
    for(bool down : {true,false}){
      auto event=CGEventCreateKeyboardEvent(nullptr,i==8?0:codes[i],down);
      if(!event) return finish(false);
      if(i==8) CGEventKeyboardSetUnicodeString(event,1,(UniChar*)key);
      if(!post(event)) return finish(false);
    }
    return finish(true);
  }
  if(x<0 || x>1 || y<0 || y>1) return finish(false);
  const NSPoint local=NSMakePoint(point.x,bounds.size.height-point.y);
  if(!NSPointInRect(local,NSScreen.mainScreen.visibleFrame)) return finish(false);
  // Occluded b3.inbox windows must not mask the application in front.
  const NSInteger top=[NSWindow windowNumberAtPoint:local belowWindowWithWindowNumber:0];
  if(top<=0 || [NSApp windowWithWindowNumber:top]!=nil) return finish(false);
  if(!strcmp(op,"scroll")){
    auto event=CGEventCreateScrollWheelEvent(nullptr,kCGScrollEventUnitLine,1,key[0]=='+'?3:-3);
    if(!event) return finish(false);
    CGEventSetLocation(event,point);
    return finish(post(event));
  }
  CGEventType type;
  if(!strcmp(op,"move")) type=kCGEventMouseMoved;
  else if(!strcmp(op,"drag")) type=kCGEventLeftMouseDragged;
  else if(!strcmp(op,"down")) type=kCGEventLeftMouseDown;
  else if(!strcmp(op,"up")) type=kCGEventLeftMouseUp;
  else return finish(false);
  return finish(post(CGEventCreateMouseEvent(nullptr,type,point,kCGMouseButtonLeft)));
}
NAPI_MODULE_INIT(){
  napi_value fn;
  napi_create_function(env,"input",NAPI_AUTO_LENGTH,input,nullptr,&fn);
  return fn;
}
