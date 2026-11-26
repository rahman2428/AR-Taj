# Progressive USDZ assets

Put each iPhone Quick Look model in `public/models/usdz/<dish-slug>/<quality>/` and configure
its URL under `usdzVariants` in `src/lib/menu/catalog.ts`. Legacy `assets.usdz` URLs remain
supported as fallbacks. See the project README for the Quick Look loading behavior.
