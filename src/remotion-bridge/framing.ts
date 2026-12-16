import type {
  AspectFormat,
  CatalogClip,
  HeroOverlayKind,
  HeroOverlayPosition,
  ScenePlan,
  VerticalFramingMode,
} from "../types/core.js";

/**
 * Verified HyperFrames safe-zone constants (`packages/core/src/safe-areas.ts` & `safeZones.ts`).
 *
 * In 9:16 (1080x1920):
 * - Top safe edge: y >= 288 px
 * - Bottom safe edge: y <= 1248 px (captions >= 672 px from bottom!)
 * - Left safe edge: x >= 120 px
 * - Right safe edge (upper, y <= 840): x <= 888 px
 * - Right safe edge (lower, y > 840, TikTok action rail): x <= 780 px
 *
 * In 16:9 (1920x1080):
 * - Title-safe box: x: 192..1728, y: 108..972
 * - Captions sit 80–120 px from bottom (default 108 px).
 */
export interface SafeZoneBounds {
  format: AspectFormat;
  canvasWidth: number;
  canvasHeight: number;
  top: number;
  bottom: number;
  left: number;
  rightUpper: number;
  rightLower: number;
  lowerRailStartY: number;
  captionBottomPx: number;
  captionLeftPx: number;
  captionMaxWidthPx: number;
}

export interface PixelBox {
  left: number;
  top: number;
  width: number;
  height: number;
  borderRadiusPx: number;
}

export interface OrganicCaptionBand {
  leftPx: number;
  maxWidthPx: number;
  bottomPx: number;
}

export interface ComponentAnchorBox {
  alignRight: boolean;
  alignCenter: boolean;
  left?: number;
  right?: number;
  top: number;
  maxWidth: number;
}

export interface FrameLayoutSpec {
  format: AspectFormat;
  mode: VerticalFramingMode | "landscape_full";
  requestedMode: VerticalFramingMode | "landscape_full";
  fallbackReason?: string;
  safeZone: SafeZoneBounds;
  primaryVideo: {
    objectFit: "cover" | "contain";
    objectPositionCss: string;
    box: PixelBox;
  };
  facecamVideo?: {
    objectFit: "cover";
    objectPositionCss: string;
    zoomScale: number;
    box: PixelBox;
    dividerTopPx: number;
  };
  blurredBackdrop?: {
    objectFit: "cover";
    objectPositionCss: string;
    blurPx: number;
    brightness: number;
    scale: number;
  };
  peakPunchZoom: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function getSafeZoneBounds(width: number, height: number): SafeZoneBounds {
  const isVertical = height > width;
  if (isVertical) {
    const scaleX = width / 1080;
    const scaleY = height / 1920;
    const left = Math.round(120 * scaleX);
    const rightUpper = Math.round(888 * scaleX);
    const rightLower = Math.round(780 * scaleX);
    const top = Math.round(288 * scaleY);
    const bottom = Math.round(1248 * scaleY);
    const lowerRailStartY = Math.round(840 * scaleY);
    // Keep bottom edge strictly at or above y = 1248 (>= 672px from bottom, adding 12px margin -> 684px).
    const captionBottomPx = Math.round(684 * scaleY);
    // Below y=840, right safe edge is 780px -> width 660px keeps every pixel inside TikTok + Reels + Shorts!
    const captionMaxWidthPx = rightLower - left;

    return {
      format: "9x16",
      canvasWidth: width,
      canvasHeight: height,
      top,
      bottom,
      left,
      rightUpper,
      rightLower,
      lowerRailStartY,
      captionBottomPx,
      captionLeftPx: left,
      captionMaxWidthPx,
    };
  }

  const scaleX = width / 1920;
  const scaleY = height / 1080;
  const left = Math.round(192 * scaleX);
  const right = Math.round(1728 * scaleX);
  const top = Math.round(108 * scaleY);
  const bottom = Math.round(972 * scaleY);

  return {
    format: "16x9",
    canvasWidth: width,
    canvasHeight: height,
    top,
    bottom,
    left,
    rightUpper: right,
    rightLower: right,
    lowerRailStartY: bottom,
    captionBottomPx: Math.round(108 * scaleY),
    captionLeftPx: left,
    captionMaxWidthPx: right - left,
  };
}

/**
 * Returns a guaranteed safe-zone box for a hero overlay slot (`top_safe`, `center_safe`, `lower_third_safe`).
 */
export function getOverlaySlotBox(
  position: "top_safe" | "center_safe" | "lower_third_safe",
  safeZone: SafeZoneBounds,
): { left: number; top: number; maxWidth: number; maxBottom: number } {
  if (safeZone.format === "9x16") {
    const scaleY = safeZone.canvasHeight / 1920;
    if (position === "top_safe") {
      return {
        left: safeZone.left,
        top: safeZone.top + Math.round(16 * scaleY),
        // Stays strictly above lowerRailStartY (840), so full upper safe width (120..888) is safe.
        maxWidth: safeZone.rightUpper - safeZone.left,
        maxBottom: safeZone.lowerRailStartY - Math.round(24 * scaleY),
      };
    }
    if (position === "center_safe") {
      return {
        left: safeZone.left,
        top: Math.round(580 * scaleY),
        // Conservative width (120..780) so taller multi-line overlays never touch TikTok's right rail.
        maxWidth: safeZone.rightLower - safeZone.left,
        maxBottom: safeZone.bottom - Math.round(220 * scaleY),
      };
    }
    // lower_third_safe: sits above the caption band while staying <= x:780 and <= y:1040.
    return {
      left: safeZone.left,
      top: Math.round(860 * scaleY),
      maxWidth: safeZone.rightLower - safeZone.left,
      maxBottom: safeZone.bottom - Math.round(180 * scaleY),
    };
  }

  // 16:9 title-safe slots (x: 192..1728, y: 108..972)
  const scaleY = safeZone.canvasHeight / 1080;
  const maxWidth = safeZone.rightUpper - safeZone.left;
  if (position === "top_safe") {
    return {
      left: safeZone.left,
      top: safeZone.top + Math.round(12 * scaleY),
      maxWidth,
      maxBottom: Math.round(400 * scaleY),
    };
  }
  if (position === "center_safe") {
    return {
      left: safeZone.left,
      top: Math.round(360 * scaleY),
      maxWidth,
      maxBottom: Math.round(740 * scaleY),
    };
  }
  return {
    left: safeZone.left,
    top: Math.round(640 * scaleY),
    maxWidth,
    maxBottom: safeZone.bottom - Math.round(130 * scaleY),
  };
}

/**
 * Computes the organic centered lower-third caption band for 9:16 shorts and 16:9 landscape.
 * - On 9:16 (1080x1920): horizontally centered (`leftPx: 84`, `maxWidthPx: 912`), `bottomPx` at
 *   `clamp(verticalBottomPct, 0.14, 0.30) * height` (default `0.20` -> `384px`).
 * - On 16:9 (1920x1080): horizontally centered (`leftPx: 192`, `maxWidthPx: 1536`, `bottomPx: 76`).
 */
export function getOrganicShortCaptionBand(
  width: number,
  height: number,
  verticalBottomPct = 0.2,
): OrganicCaptionBand {
  const isVertical = height > width;
  if (isVertical) {
    const leftPx = Math.round(width * (84 / 1080));
    const maxWidthPx = width - leftPx * 2;
    const clampedPct = clamp(
      Number.isFinite(verticalBottomPct) ? verticalBottomPct : 0.2,
      0.14,
      0.3,
    );
    const bottomPx = Math.round(height * clampedPct);
    return { leftPx, maxWidthPx, bottomPx };
  }

  const leftPx = Math.round(width * (192 / 1920));
  const maxWidthPx = width - leftPx * 2;
  const bottomPx = Math.round(height * (76 / 1080));
  return { leftPx, maxWidthPx, bottomPx };
}

/**
 * Computes anchored component placement for hero overlays and HUD feature boxes across 16:9 & 9:16.
 * Anchors `top_right` (and `feature_box` on `top_safe`, or `hook_title` on `top_safe` in 16:9)
 * cleanly into the top-right HUD corner so left-side game menus remain unobstructed.
 */
export function getComponentAnchorBox(
  position: HeroOverlayPosition,
  kind: HeroOverlayKind | undefined,
  width: number,
  height: number,
): ComponentAnchorBox {
  const isVertical = height > width;
  const safeZone = getSafeZoneBounds(width, height);

  const useTopRight =
    position === "top_right" ||
    (kind === "feature_box" && position === "top_safe") ||
    (!isVertical && kind === "hook_title" && position === "top_safe");

  if (useTopRight) {
    if (!isVertical) {
      return {
        alignRight: true,
        alignCenter: false,
        right: Math.round(width * (56 / 1920)),
        top: Math.round(height * (48 / 1080)),
        maxWidth: Math.round(width * (470 / 1920)),
      };
    }
    return {
      alignRight: true,
      alignCenter: false,
      right: Math.round(width * (44 / 1080)),
      top: Math.round(height * (148 / 1920)),
      maxWidth: Math.round(width * (560 / 1080)),
    };
  }

  if (position === "top_left") {
    if (!isVertical) {
      return {
        alignRight: false,
        alignCenter: false,
        left: Math.round(width * (56 / 1920)),
        top: Math.round(height * (48 / 1080)),
        maxWidth: Math.round(width * (470 / 1920)),
      };
    }
    return {
      alignRight: false,
      alignCenter: false,
      left: Math.round(width * (44 / 1080)),
      top: Math.round(height * (148 / 1920)),
      maxWidth: Math.round(width * (560 / 1080)),
    };
  }

  if (position === "top_center" || (isVertical && kind === "hook_title" && position === "top_safe")) {
    if (!isVertical) {
      const maxWidth = Math.round(width * (1000 / 1920));
      return {
        alignRight: false,
        alignCenter: true,
        left: Math.round((width - maxWidth) / 2),
        top: Math.round(height * (48 / 1080)),
        maxWidth,
      };
    }
    const maxWidth = Math.round(width * (900 / 1080));
    return {
      alignRight: false,
      alignCenter: true,
      left: Math.round((width - maxWidth) / 2),
      top: Math.round(height * (position === "top_center" ? 164 / 1920 : 220 / 1920)),
      maxWidth,
    };
  }

  if (position === "lower_left") {
    if (!isVertical) {
      return {
        alignRight: false,
        alignCenter: false,
        left: Math.round(width * (56 / 1920)),
        top: Math.round(height * (740 / 1080)),
        maxWidth: Math.round(width * (560 / 1920)),
      };
    }
    return {
      alignRight: false,
      alignCenter: false,
      left: Math.round(width * (64 / 1080)),
      top: Math.round(height * (1140 / 1920)),
      maxWidth: Math.round(width * (640 / 1080)),
    };
  }

  if (position === "center_safe") {
    const slot = getOverlaySlotBox("center_safe", safeZone);
    const maxWidth = isVertical ? Math.round(width * (900 / 1080)) : Math.round(width * (1080 / 1920));
    return {
      alignRight: false,
      alignCenter: true,
      left: Math.round((width - maxWidth) / 2),
      top: slot.top,
      maxWidth,
    };
  }

  if (position === "lower_third_safe") {
    const slot = getOverlaySlotBox("lower_third_safe", safeZone);
    return {
      alignRight: false,
      alignCenter: false,
      left: slot.left,
      top: slot.top,
      maxWidth: slot.maxWidth,
    };
  }

  // Generic `top_safe` fallback.
  const slot = getOverlaySlotBox("top_safe", safeZone);
  return {
    alignRight: false,
    alignCenter: false,
    left: slot.left,
    top: slot.top,
    maxWidth: slot.maxWidth,
  };
}

/**
 * Computes adaptive video framing layout for both 9:16 (3-mode: `focal_crop`,
 * `facecam_split`, `cinema_hud_card`) and 16:9 (`landscape_full`).
 */
export function computeVerticalFrameLayout(
  scene: ScenePlan,
  clip: CatalogClip,
  width: number,
  height: number,
): FrameLayoutSpec {
  const safeZone = getSafeZoneBounds(width, height);
  const peakPunchZoom = clamp(
    Number.isFinite(scene.peakPunchZoom) ? scene.peakPunchZoom : 1.06,
    1.0,
    1.18,
  );

  const focalX = clamp(
    Number.isFinite(scene.focalCenterXNorm)
      ? scene.focalCenterXNorm
      : clip.focal_region_9x16.center_x_norm,
    0.05,
    0.95,
  );
  const focalY = clamp(
    Number.isFinite(scene.focalCenterYNorm)
      ? scene.focalCenterYNorm
      : clip.focal_region_9x16.center_y_norm,
    0.05,
    0.95,
  );
  const objectPositionCss = `${Math.round(focalX * 1000) / 10}% ${Math.round(focalY * 1000) / 10}%`;

  // Landscape 16:9 composition: full-frame cover centered cleanly.
  if (safeZone.format === "16x9") {
    return {
      format: "16x9",
      mode: "landscape_full",
      requestedMode: "landscape_full",
      safeZone,
      primaryVideo: {
        objectFit: "cover",
        objectPositionCss: "50% 50%",
        box: { left: 0, top: 0, width, height, borderRadiusPx: 0 },
      },
      peakPunchZoom,
    };
  }

  // Portrait 9:16 adaptive 3-mode framing.
  const requestedMode: VerticalFramingMode = scene.verticalMode ?? "focal_crop";

  if (requestedMode === "facecam_split") {
    const rawBox = clip.focal_region_9x16.facecam_box_norm;
    const hasValidFacecam =
      Boolean(clip.focal_region_9x16.has_facecam) &&
      Array.isArray(rawBox) &&
      rawBox.length === 4 &&
      rawBox.every((n) => Number.isFinite(n));

    if (hasValidFacecam && rawBox) {
      const [rx1, ry1, rx2, ry2] = rawBox;
      const x1 = clamp(Math.min(rx1, rx2), 0, 1);
      const y1 = clamp(Math.min(ry1, ry2), 0, 1);
      const x2 = clamp(Math.max(rx1, rx2), 0, 1);
      const y2 = clamp(Math.max(ry1, ry2), 0, 1);
      const boxW = Math.max(0.08, x2 - x1);
      const boxH = Math.max(0.08, y2 - y1);

      const camCenterX = clamp((x1 + x2) / 2, 0.05, 0.95);
      const camCenterY = clamp((y1 + y2) / 2, 0.05, 0.95);
      const topHeight = Math.round(height * 0.35);
      const bottomHeight = height - topHeight;
      // Zoom enough to frame the facecam tightly inside the top 35% split panel.
      const zoomScale = clamp(Math.min(0.85 / boxW, 0.85 / boxH), 1.35, 3.6);

      return {
        format: "9x16",
        mode: "facecam_split",
        requestedMode,
        safeZone,
        facecamVideo: {
          objectFit: "cover",
          objectPositionCss: `${Math.round(camCenterX * 1000) / 10}% ${Math.round(camCenterY * 1000) / 10}%`,
          zoomScale: Math.round(zoomScale * 100) / 100,
          box: { left: 0, top: 0, width, height: topHeight, borderRadiusPx: 0 },
          dividerTopPx: topHeight,
        },
        primaryVideo: {
          objectFit: "cover",
          objectPositionCss,
          box: { left: 0, top: topHeight, width, height: bottomHeight, borderRadiusPx: 0 },
        },
        peakPunchZoom,
      };
    }

    // Graceful fallback when facecam_box_norm is missing.
    return {
      format: "9x16",
      mode: "focal_crop",
      requestedMode,
      fallbackReason: "facecam_box_norm missing or invalid; fell back to focal_crop",
      safeZone,
      primaryVideo: {
        objectFit: "cover",
        objectPositionCss,
        box: { left: 0, top: 0, width, height, borderRadiusPx: 0 },
      },
      peakPunchZoom,
    };
  }

  if (requestedMode === "cinema_hud_card") {
    const cardMarginX = Math.round(width * (36 / 1080));
    const cardWidth = width - cardMarginX * 2;
    const cardHeight = Math.round((cardWidth * 9) / 16);
    // Place the 16:9 card cleanly in the upper-middle visual zone (y: 480..1047), leaving room for safe-zone captions below.
    const cardTop = Math.round(height * (480 / 1920));

    return {
      format: "9x16",
      mode: "cinema_hud_card",
      requestedMode,
      safeZone,
      blurredBackdrop: {
        objectFit: "cover",
        objectPositionCss,
        blurPx: 28,
        brightness: 0.42,
        scale: 1.12,
      },
      primaryVideo: {
        objectFit: "contain",
        objectPositionCss: "50% 50%",
        box: {
          left: cardMarginX,
          top: cardTop,
          width: cardWidth,
          height: cardHeight,
          borderRadiusPx: 20,
        },
      },
      peakPunchZoom: Math.min(peakPunchZoom, 1.06),
    };
  }

  // Default: `focal_crop` full-bleed vertical crop tracking focal_region_9x16.
  return {
    format: "9x16",
    mode: "focal_crop",
    requestedMode,
    safeZone,
    primaryVideo: {
      objectFit: "cover",
      objectPositionCss,
      box: { left: 0, top: 0, width, height, borderRadiusPx: 0 },
    },
    peakPunchZoom,
  };
}
