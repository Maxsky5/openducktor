#import "ODTPhotoPicker.h"

#import <PhotosUI/PHPicker.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <dlfcn.h>

typedef void (^ODTPhotoResult)(NSArray<NSDictionary<NSString *, id> *> * _Nullable, NSError * _Nullable);

static NSError *photoError(NSString *message) {
  return [NSError errorWithDomain:@"OpenDucktorPhotoPicker"
                             code:1
                         userInfo:@{NSLocalizedDescriptionKey: message}];
}

static BOOL loadPhotosUI(void) {
  static void *library;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    library = dlopen("/System/Library/Frameworks/PhotosUI.framework/PhotosUI", RTLD_LAZY | RTLD_LOCAL);
  });
  return library != NULL;
}

@interface ODTPhotoPicker () <PHPickerViewControllerDelegate, UIAdaptivePresentationControllerDelegate>
@property (nonatomic, copy, nullable) ODTPhotoResult pending;
@end

@implementation ODTPhotoPicker

- (void)presentFrom:(UIViewController *)presenter
           multiple:(BOOL)multiple
         completion:(ODTPhotoResult)completion {
  if (self.pending) {
    completion(nil, photoError(@"Photos is already open. Finish the current selection."));
    return;
  }
  self.pending = completion;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    BOOL loaded = loadPhotosUI();
    dispatch_async(dispatch_get_main_queue(), ^{
      Class configClass = NSClassFromString(@"PHPickerConfiguration");
      Class filterClass = NSClassFromString(@"PHPickerFilter");
      Class pickerClass = NSClassFromString(@"PHPickerViewController");
      if (!loaded || !configClass || !filterClass || !pickerClass) {
        [self finish:nil error:photoError(@"Photos could not open. Use the Files picker to select an image.")];
        return;
      }
      if (!presenter.viewIfLoaded.window || presenter.presentedViewController) {
        [self finish:nil error:photoError(@"Photos could not open. Close the current sheet and try again.")];
        return;
      }
      PHPickerConfiguration *config = [[configClass alloc] init];
      config.filter = [filterClass imagesFilter];
      config.selectionLimit = multiple ? 0 : 1;
      config.preferredAssetRepresentationMode = PHPickerConfigurationAssetRepresentationModeCompatible;
      PHPickerViewController *picker = [[pickerClass alloc] initWithConfiguration:config];
      picker.delegate = self;
      picker.presentationController.delegate = self;
      [presenter presentViewController:picker animated:YES completion:nil];
    });
  });
}

- (void)picker:(PHPickerViewController *)picker didFinishPicking:(NSArray<PHPickerResult *> *)results {
  [picker dismissViewControllerAnimated:YES completion:^{
    [self copyPhotos:results index:0 saved:[NSMutableArray array]];
  }];
}

- (void)presentationControllerDidDismiss:(UIPresentationController *)presentationController {
  [self finish:@[] error:nil];
}

- (void)finish:(NSArray<NSDictionary<NSString *, id> *> * _Nullable)files
         error:(NSError * _Nullable)error {
  ODTPhotoResult completion = self.pending;
  self.pending = nil;
  if (completion) completion(files, error);
}

- (void)copyPhotos:(NSArray<PHPickerResult *> *)results
             index:(NSUInteger)index
             saved:(NSMutableArray<NSDictionary<NSString *, id> *> *)saved {
  if (index == results.count) {
    dispatch_async(dispatch_get_main_queue(), ^{ [self finish:saved error:nil]; });
    return;
  }
  NSItemProvider *provider = results[index].itemProvider;
  [provider loadFileRepresentationForTypeIdentifier:UTTypeImage.identifier
                                 completionHandler:^(NSURL *url, NSError *providerError) {
    NSError *error = providerError;
    NSDictionary<NSString *, id> *file = url ? [self copyPhoto:url provider:provider error:&error] : nil;
    if (!file) {
      for (NSDictionary *item in saved) {
        [NSFileManager.defaultManager removeItemAtURL:[NSURL URLWithString:item[@"uri"]] error:nil];
      }
      dispatch_async(dispatch_get_main_queue(), ^{
        [self finish:nil error:error ?: photoError(@"The selected image could not be read. Pick the image again.")];
      });
      return;
    }
    [saved addObject:file];
    [self copyPhotos:results index:index + 1 saved:saved];
  }];
}

- (nullable NSDictionary<NSString *, id> *)copyPhoto:(NSURL *)source
                                            provider:(NSItemProvider *)provider
                                               error:(NSError **)error {
  NSFileManager *files = NSFileManager.defaultManager;
  NSURL *cache = [files URLForDirectory:NSCachesDirectory
                              inDomain:NSUserDomainMask
                     appropriateForURL:nil
                                create:NO
                                 error:error];
  if (!cache) return nil;
  NSURL *directory = [cache URLByAppendingPathComponent:@"ImagePicker" isDirectory:YES];
  if (![files createDirectoryAtURL:directory withIntermediateDirectories:YES attributes:nil error:error]) {
    return nil;
  }

  NSString *extension = source.pathExtension.lowercaseString;
  NSString *fileKey = NSUUID.UUID.UUIDString;
  NSString *targetName = extension.length ? [fileKey stringByAppendingPathExtension:extension] : fileKey;
  NSURL *target = [directory URLByAppendingPathComponent:targetName];
  NSNumber *size;
  if (![source getResourceValue:&size forKey:NSURLFileSizeKey error:error] ||
      ![files copyItemAtURL:source toURL:target error:error]) {
    return nil;
  }

  NSString *name = provider.suggestedName.lastPathComponent;
  if (!name.length) name = @"photo";
  if (extension.length && ![name.pathExtension.lowercaseString isEqualToString:extension]) {
    name = [name stringByAppendingPathExtension:extension];
  }
  UTType *type = extension.length ? [UTType typeWithFilenameExtension:extension] : nil;
  return @{@"fileName": name, @"mimeType": type.preferredMIMEType ?: @"", @"fileSize": size ?: @0, @"uri": target.absoluteString};
}
@end
