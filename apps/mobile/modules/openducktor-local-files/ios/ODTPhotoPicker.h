#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

@interface ODTPhotoPicker : NSObject
- (void)presentFrom:(UIViewController *)presenter
           multiple:(BOOL)multiple
         completion:(void (^)(NSArray<NSDictionary<NSString *, id> *> * _Nullable, NSError * _Nullable))completion
  NS_SWIFT_NAME(present(from:multiple:completion:));
@end

NS_ASSUME_NONNULL_END
