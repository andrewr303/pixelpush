// Viewport device presets ported from Airship (Phone, Tablet, Desktop).
// Groups are newest-first so shared dimensions resolve to the latest model.

export const MIN_FRAME_SIDE = 120
export const MAX_FRAMES = 8

export const PRESET_GROUPS = [
  {
    id: "phone",
    label: "Phone",
    presets: [
      { id: "iphone-17", label: "iPhone 17", width: 402, height: 874 },
      { id: "iphone-16-pro", label: "iPhone 16 & 17 Pro", width: 402, height: 874 },
      { id: "iphone-16", label: "iPhone 16", width: 393, height: 852 },
      { id: "iphone-16-pro-max", label: "iPhone 16 & 17 Pro Max", width: 440, height: 956 },
      { id: "iphone-16-plus", label: "iPhone 16 Plus", width: 430, height: 932 },
      { id: "iphone-air", label: "iPhone Air", width: 420, height: 912 },
      { id: "iphone-14-pro-max", label: "iPhone 14 & 15 Pro Max", width: 430, height: 932 },
      { id: "iphone-14-pro", label: "iPhone 14 & 15 Pro", width: 393, height: 852 },
      { id: "iphone-13", label: "iPhone 13 & 14", width: 390, height: 844 },
      { id: "iphone-14-plus", label: "iPhone 14 Plus", width: 428, height: 926 },
      { id: "android-compact", label: "Android Compact", width: 412, height: 917 },
      { id: "android-medium", label: "Android Medium", width: 700, height: 840 }
    ]
  },
  {
    id: "tablet",
    label: "Tablet",
    presets: [
      { id: "ipad-mini", label: 'iPad mini 8.3"', width: 744, height: 1133 },
      { id: "ipad-pro-11", label: 'iPad Pro 11"', width: 834, height: 1194 },
      { id: "ipad-pro-12-9", label: 'iPad Pro 12.9"', width: 1024, height: 1366 },
      { id: "surface-pro-8", label: "Surface Pro 8", width: 1440, height: 960 },
      { id: "android-expanded", label: "Android Expanded", width: 1280, height: 800 }
    ]
  },
  {
    id: "desktop",
    label: "Desktop",
    presets: [
      { id: "macbook-air", label: "MacBook Air", width: 1280, height: 832 },
      { id: "macbook-pro-14", label: 'MacBook Pro 14"', width: 1512, height: 982 },
      { id: "macbook-pro-16", label: 'MacBook Pro 16"', width: 1728, height: 1117 },
      { id: "desktop", label: "Desktop", width: 1440, height: 1024 },
      { id: "wireframe", label: "Wireframes", width: 1440, height: 1024 },
      { id: "tv", label: "TV", width: 1280, height: 720 }
    ]
  }
]

export const PRESETS = PRESET_GROUPS.flatMap((g) => g.presets)

export function presetById(id) {
  return PRESETS.find((p) => p.id === id) ?? null
}

export function groupOfPreset(id) {
  return PRESET_GROUPS.find((g) => g.presets.some((p) => p.id === id)) ?? null
}

export function matchPreset(width, height, preferId = null) {
  const fits = (p) =>
    (p.width === width && p.height === height) ||
    (p.height === width && p.width === height)
  const preferred = presetById(preferId)
  return (preferred && fits(preferred) ? preferred : PRESETS.find(fits)) ?? null
}
