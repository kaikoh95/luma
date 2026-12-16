#import <Foundation/Foundation.h>

/// Holding this object maintains one optional software monitor. Releasing it
/// removes only that monitor. It never changes the primary screen or mirrors it.
@interface LumaVirtualMonitor : NSObject
+ (BOOL)isSupported NS_SWIFT_NAME(available());
+ (nullable instancetype)createMonitor NS_SWIFT_NAME(open());
@property(nonatomic, readonly) uint32_t displayID;
@end
