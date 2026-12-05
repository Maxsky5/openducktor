Pod::Spec.new do |s|
  s.name           = 'OpenDucktorBorderRay'
  s.version        = '1.0.0'
  s.summary        = 'Single-layer native border ray animation for OpenDucktor'
  s.license        = 'Apache-2.0'
  s.author         = 'OpenDucktor'
  s.homepage       = 'https://github.com/Maxsky5/openducktor.git'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/Maxsky5/openducktor.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
