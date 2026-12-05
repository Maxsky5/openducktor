Pod::Spec.new do |s|
  s.name = 'OpenDucktorLocalFiles'
  s.version = '1.0.0'
  s.summary = 'Local file access for OpenDucktor on iOS'
  s.license = 'Apache-2.0'
  s.author = 'OpenDucktor'
  s.homepage = 'https://github.com/Maxsky5/openducktor'
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.source = { git: 'https://github.com/Maxsky5/openducktor.git' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.{swift,h,m}'
  s.public_header_files = '**/*.h'
  s.frameworks = ['UIKit', 'UniformTypeIdentifiers']
  # PhotosUI should load when the picker opens.
  s.compiler_flags = '-fno-autolink'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES', 'SWIFT_COMPILATION_MODE' => 'wholemodule' }
end
