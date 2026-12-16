#import "VirtualMonitor.h"
#import <CoreGraphics/CoreGraphics.h>

// The optional software display interface is not part of the public SDK.
// Resolve it only at runtime. Keep selector and ABI declarations here, so a
// missing macOS capability never prevents ordinary sharing or app launch.
@protocol LumaDescriptor
- (void)setQueue:(dispatch_queue_t)queue;
- (void)setName:(NSString *)name;
- (void)setVendorID:(uint32_t)vendor;
- (void)setProductID:(uint32_t)product;
- (void)setSerialNum:(uint32_t)serial;
- (void)setSerialNumber:(uint32_t)serial;
- (void)setMaxPixelsWide:(uint32_t)width;
- (void)setMaxPixelsHigh:(uint32_t)height;
- (void)setSizeInMillimeters:(CGSize)millimeters;
- (void)setWhitePoint:(CGPoint)point;
- (void)setRedPrimary:(CGPoint)point;
- (void)setGreenPrimary:(CGPoint)point;
- (void)setBluePrimary:(CGPoint)point;
@end

@protocol LumaMode
- (instancetype)initWithWidth:(uint32_t)width height:(uint32_t)height refreshRate:(double)hz;
@end
@protocol LumaSettings
- (void)setModes:(NSArray *)modes;
- (void)setHiDPI:(uint32_t)value;
@end
@protocol LumaDisplay
- (instancetype)initWithDescriptor:(id)descriptor;
- (BOOL)applySettings:(id)settings;
- (uint32_t)displayID;
@end

@implementation LumaVirtualMonitor {
    id<LumaDisplay> _monitor;
}

+ (BOOL)isSupported {
    Class display = NSClassFromString(@"CGVirtualDisplay");
    return [display instancesRespondToSelector:@selector(initWithDescriptor:)] &&
           [display instancesRespondToSelector:@selector(applySettings:)] &&
           [display instancesRespondToSelector:@selector(displayID)] &&
           [NSClassFromString(@"CGVirtualDisplayMode") instancesRespondToSelector:@selector(initWithWidth:height:refreshRate:)] &&
           [NSClassFromString(@"CGVirtualDisplaySettings") instancesRespondToSelector:@selector(setModes:)] &&
           [NSClassFromString(@"CGVirtualDisplayDescriptor") instancesRespondToSelector:@selector(setQueue:)];
}

+ (instancetype)createMonitor {
    if (![self isSupported] || ![NSThread isMainThread]) return nil;
    @try {
        id<LumaDescriptor, NSObject> spec = [NSClassFromString(@"CGVirtualDisplayDescriptor") new];
        [spec setQueue:dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0)];
        [spec setName:@"Luma Display"];
        [spec setVendorID:0x32AD];
        [spec setProductID:0x4C55];
        [spec setSerialNum:0x4D410001];
        if ([spec respondsToSelector:@selector(setSerialNumber:)]) [spec setSerialNumber:0x4D410001];
        // sRGB primaries, D65, 1280×800 at approximately 100 points per inch.
        [spec setRedPrimary:CGPointMake(.64,.33)];
        [spec setGreenPrimary:CGPointMake(.30,.60)];
        [spec setBluePrimary:CGPointMake(.15,.06)];
        [spec setWhitePoint:CGPointMake(.3127,.3290)];
        [spec setSizeInMillimeters:CGSizeMake(325,203)];
        [spec setMaxPixelsWide:1280];
        [spec setMaxPixelsHigh:800];
        id<LumaMode> mode = [(id<LumaMode>)[NSClassFromString(@"CGVirtualDisplayMode") alloc]
                             initWithWidth:1280 height:800 refreshRate:60.0];
        if (!mode) return nil;
        id<LumaSettings> settings = [NSClassFromString(@"CGVirtualDisplaySettings") new];
        [settings setModes:@[mode]];
        [settings setHiDPI:0];
        id<LumaDisplay> display = [(id<LumaDisplay>)[NSClassFromString(@"CGVirtualDisplay") alloc]
                                   initWithDescriptor:spec];
        if (![display applySettings:settings]) return nil;
        uint32_t identifier = [display displayID];
        if (identifier == kCGNullDirectDisplay) return nil;
        LumaVirtualMonitor *handle = [self new];
        handle->_monitor = display;
        handle->_displayID = identifier;
        return handle;
    } @catch (NSException *exception) {
        return nil;
    }
}
@end
