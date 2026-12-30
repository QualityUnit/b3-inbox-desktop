#import <AppKit/AppKit.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <VideoToolbox/VideoToolbox.h>

VTCompressionSessionRef create_hardware(void *data,
                                        VTCompressionOutputCallback callback) {
  @autoreleasepool {
    VTCompressionSessionRef session = NULL;
    NSDictionary *required = @{
      (__bridge NSString *)
      kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder : @YES
    };
    OSStatus status =
        VTCompressionSessionCreate(NULL, 1280, 720, kCMVideoCodecType_H264,
                                   (__bridge CFDictionaryRef)required, NULL,
                                   NULL, callback, data, &session);
    if (status || !session)
      return NULL;
    NSDictionary *options = @{
      (__bridge NSString *)kVTCompressionPropertyKey_RealTime : @YES,
      (__bridge NSString *)kVTCompressionPropertyKey_AllowFrameReordering : @NO,
      (__bridge NSString *)kVTCompressionPropertyKey_ExpectedFrameRate : @15,
      (__bridge NSString *)kVTCompressionPropertyKey_MaxKeyFrameInterval : @30,
      (__bridge NSString *)kVTCompressionPropertyKey_AverageBitRate : @1000000,
    };
    CFTypeRef enabled = NULL;
    BOOL ok =
        !VTSessionSetProperties(session, (__bridge CFDictionaryRef)options) &&
        !VTCompressionSessionPrepareToEncodeFrames(session) &&
        !VTSessionCopyProperty(
            session,
            kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder,
            NULL, &enabled) &&
        enabled == kCFBooleanTrue;
    if (enabled)
      CFRelease(enabled);
    if (!ok) {
      VTCompressionSessionInvalidate(session);
      CFRelease(session);
      return NULL;
    }
    return session;
  }
}

// Synthetic input only. Flat colors with a moving stripe exercise inter-frame
// coding.
CVPixelBufferRef synthetic_pixel(uint32_t frame) {
  @autoreleasepool {
    CVPixelBufferRef pixel = NULL;
    NSDictionary *props =
        @{(__bridge NSString *)kCVPixelBufferIOSurfacePropertiesKey : @{}};
    if (CVPixelBufferCreate(NULL, 1280, 720, kCVPixelFormatType_32BGRA,
                            (__bridge CFDictionaryRef)props, &pixel))
      return NULL;
    if (CVPixelBufferLockBaseAddress(pixel, 0)) {
      CFRelease(pixel);
      return NULL;
    }
    for (int y = 0; y < 720; y++) {
      uint32_t *row =
          (uint32_t *)((uint8_t *)CVPixelBufferGetBaseAddress(pixel) +
                       y * CVPixelBufferGetBytesPerRow(pixel));
      for (int x = 0; x < 1280; x++)
        row[x] = ((x + frame * 10) % 640 < 48) ? 0xff126658 : 0xffe6f4f3;
    }
    CVPixelBufferUnlockBaseAddress(pixel, 0);
    return pixel;
  }
}

extern void picker_selected(void *);
@interface B3Probe : NSObject <SCContentSharingPickerObserver, SCStreamOutput,
                               SCStreamDelegate, NSWindowDelegate>
@property void *state;
@property bool (*frame)(void *, CVPixelBufferRef);
@property void (*revoke)(void *);
@property(strong) NSWindow *window;
@property(strong) NSButton *button;
@property(strong) SCStream *selected;
@property BOOL pending;
@property BOOL done;
@end
@implementation B3Probe
- (void)show {
  self.window = [[NSWindow alloc]
      initWithContentRect:NSMakeRect(0, 0, 410, 120)
                styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable
                  backing:NSBackingStoreBuffered
                    defer:NO];
  self.window.releasedWhenClosed = NO;
  self.window.title = @"Local video test";
  self.window.level = NSFloatingWindowLevel;
  self.window.delegate = self;
  NSTextField *label = [NSTextField
      labelWithString:@"10 seconds · No audio, storage or network"];
  label.frame = NSMakeRect(12, 75, 386, 24);
  label.alignment = NSTextAlignmentCenter;
  [self.window.contentView addSubview:label];
  self.button = [NSButton buttonWithTitle:@"Choose one window…"
                                   target:self
                                   action:@selector(choose:)];
  self.button.frame = NSMakeRect(25, 20, 360, 40);
  [self.window.contentView addSubview:self.button];
  [self.window center];
  [self.window makeKeyAndOrderFront:nil];
  [NSApp activate];
}
- (void)choose:(id)sender {
  if (self.done || self.pending || self.selected)
    return;
  self.pending = YES;
  self.button.action = @selector(stop:);
  self.button.title = @"Cancel";
  SCContentSharingPicker *picker = SCContentSharingPicker.sharedPicker;
  SCContentSharingPickerConfiguration *config =
      [SCContentSharingPickerConfiguration new];
  config.allowedPickerModes = SCContentSharingPickerModeSingleWindow;
  config.allowsChangingSelectedContent = NO;
  config.excludedWindowIDs = @[ @(self.window.windowNumber) ];
  picker.defaultConfiguration = config;
  picker.maximumStreamCount = @1;
  [picker addObserver:self];
  picker.active = YES;
  [picker presentPickerUsingContentStyle:SCShareableContentStyleWindow];
}
- (void)stop:(id)sender {
  if (self.done)
    return;
  self.done = YES;
  self.revoke(self.state);
  self.state = NULL;
  self.button.enabled = NO;
  self.button.title = @"Stopped";
  [SCContentSharingPicker.sharedPicker removeObserver:self];
  SCContentSharingPicker.sharedPicker.active = NO;
  [self.selected stopCaptureWithCompletionHandler:nil];
  self.selected = nil;
  [NSApp stop:nil];
  [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined
                                      location:NSZeroPoint
                                 modifierFlags:0
                                     timestamp:0
                                  windowNumber:0
                                       context:nil
                                       subtype:0
                                         data1:0
                                         data2:0]
           atStart:NO];
}
- (void)windowWillClose:(NSNotification *)notification {
  [self stop:nil];
}
- (void)fail {
  dispatch_async(dispatch_get_main_queue(), ^{
    [self stop:nil];
  });
}
- (void)contentSharingPickerStartDidFailWithError:(NSError *)error {
  [self fail];
}
- (void)contentSharingPicker:(SCContentSharingPicker *)picker
          didCancelForStream:(SCStream *)stream {
  [self fail];
}
- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
  [self fail];
}
- (void)contentSharingPicker:(SCContentSharingPicker *)picker
         didUpdateWithFilter:(SCContentFilter *)filter
                   forStream:(SCStream *)stream {
  dispatch_async(dispatch_get_main_queue(), ^{
    if (self.done || !self.pending || stream ||
        filter.style != SCShareableContentStyleWindow || !self.window.visible) {
      [self stop:nil];
      return;
    }
    self.pending = NO;
    self.button.title = @"Stop local capture";
    SCStreamConfiguration *config = [SCStreamConfiguration new];
    config.width = 1280;
    config.height = 720;
    config.minimumFrameInterval = CMTimeMake(1, 15);
    config.queueDepth = 3;
    config.pixelFormat = kCVPixelFormatType_32BGRA;
    config.capturesAudio = NO;
    self.selected = [[SCStream alloc] initWithFilter:filter
                                       configuration:config
                                            delegate:self];
    if (![self.selected addStreamOutput:self
                                   type:SCStreamOutputTypeScreen
                     sampleHandlerQueue:dispatch_get_main_queue()
                                  error:nil]) {
      [self stop:nil];
      return;
    }
    picker_selected(self.state);
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC),
                   dispatch_get_main_queue(), ^{
                     [self stop:nil];
                   });
    [self.selected startCaptureWithCompletionHandler:^(NSError *err) {
      if (err)
        [self fail];
    }];
  });
}
- (void)stream:(SCStream *)stream
    didOutputSampleBuffer:(CMSampleBufferRef)sample
                   ofType:(SCStreamOutputType)type {
  if (self.done || stream != self.selected || type != SCStreamOutputTypeScreen)
    return;
  NSArray *attachments =
      (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample,
                                                                  false);
  NSNumber *status = attachments.firstObject[SCStreamFrameInfoStatus];
  if (!status || status.integerValue != SCFrameStatusComplete) {
    if (!status || (status.integerValue != SCFrameStatusIdle &&
                    status.integerValue != SCFrameStatusStarted))
      [self stop:nil];
    return;
  }
  CVPixelBufferRef pixel = CMSampleBufferGetImageBuffer(sample);
  if (!self.window.visible || !pixel || !self.frame(self.state, pixel))
    [self stop:nil];
}
@end
void run_picker(void *state, bool (*frame)(void *, CVPixelBufferRef),
                void (*stop)(void *)) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    B3Probe *probe = [B3Probe new];
    probe.state = state;
    probe.frame = frame;
    probe.revoke = stop;
    [probe show];
    [NSApp run];
    [probe stop:nil];
  }
}
