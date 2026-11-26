import type { DeviceCapabilities } from "../capabilities";
import type { MenuDish } from "@/lib/menu/types";
import { createQuickLookEngine } from "./quick-look-engine";
import { createViewerEngine } from "./viewer-engine";
import { createWebXrEngine } from "./webxr-engine";
import type { RenderEngineDescriptor } from "./types";

export function resolveRenderEngine(
  capabilities: DeviceCapabilities,
  dish: MenuDish,
  options?: {
    quickLookReady?: boolean;
  }
): RenderEngineDescriptor {
  if (capabilities.supportsWebXR) {
    return createWebXrEngine();
  }

  if (capabilities.supportsQuickLook) {
    const hasUsdzAsset =
      options?.quickLookReady ??
      Boolean(
        (dish.assets.usdzVariants?.low ??
          dish.assets.usdzVariants?.mid ??
          dish.assets.usdzVariants?.high ??
          dish.assets.usdz) &&
          dish.assets.usdzReady
      );
    return createQuickLookEngine({
      hasUsdzAsset
    });
  }

  return createViewerEngine();
}
