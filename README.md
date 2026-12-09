# Lumiere Table AR

A cinematic restaurant menu built with Next.js and a capability-driven rendering pipeline:

- `webxr` on supported Android browsers for immersive AR
- `quick-look` on iPhone/iPad when matching USDZ assets are present
- `viewer` fallback everywhere else with premium 3D interaction

## Scripts

- `npm run dev`
- `npm run build`
- `npm run typecheck`
- `npm run lint`
- `npm run cf:upload-models` to upload GLB/USDZ assets to Cloudflare R2
- `npm run preview` to build and run the Cloudflare Worker locally
- `npm run deploy` to deploy the Worker to Cloudflare

## Vercel Project Connections

The production menu, model host, and standalone kitchen app are deployed separately:

- Menu: `https://ar-taj.vercel.app`
- 3D models: `https://artajmodel.vercel.app`
- Kitchen: `https://ar-taj-kitchen.vercel.app`

In the menu project's Vercel environment, set `NEXT_PUBLIC_MODEL_BASE_URL` to
`https://artajmodel.vercel.app`. The production build also uses this model host as its default.
The model-only project root is `public/`; its `vercel.json` enables cross-origin GLB/USDZ reads
and short-lived caching. Redeploy that project after adding the configuration.

The kitchen app calls the menu's `/api/orders` endpoint. Set
`NEXT_PUBLIC_MENU_API_URL=https://ar-taj.vercel.app/api/orders` in the kitchen project's Vercel
environment and redeploy it. The menu API allows the production kitchen origin; `/kitchen` on the
menu site redirects staff to the standalone kitchen app. The kitchen header links back to the menu.

### MySQL Order and Payment Storage

The Vercel menu project uses MySQL as the production source of truth. Orders are inserted
transactionally with a verified checkout payment record; Razorpay webhooks are also recorded in
`payment_history` and linked to orders when available. Order status changes update the stored
order. Order APIs keep their existing 30-day kitchen view, while database records and payment
history remain available for longer-term retention.

1. Create a dedicated MySQL application database with a provider that accepts connections from
   Vercel serverless functions. Do not point the app at a built-in schema such as `sys`.
2. Add these environment variables to the menu project's Vercel settings for Production,
   Preview, and Development as appropriate:

   | Variable | Purpose |
   |---|---|
   | `DATABASE_URL` | Private MySQL connection URL, for example `mysql://USER:PASSWORD@HOST:3306/DATABASE`; the database name at the end must be your application database |
   | `MYSQL_SSL_CA` | Optional trusted CA certificate when required by your provider; production TLS is enabled by default |
   | `RAZORPAY_KEY_ID` | Public Razorpay checkout key ID |
   | `RAZORPAY_KEY_SECRET` | Server-only secret used to validate checkout signatures |
   | `RAZORPAY_WEBHOOK_SECRET` | Server-only secret configured for Razorpay webhooks |

   URL-encode special characters in the database username and password. Never use a
   `NEXT_PUBLIC_` prefix for database or payment secrets. The database user must have
   permission to create tables; the app automatically creates `restaurant_orders` and
   `payment_history` on first database access. Alternatively, a database administrator can
   provision them using [`database/schema.sql`](./database/schema.sql).
3. Configure the Razorpay webhook URL as
   `https://ar-taj.vercel.app/api/webhooks/razorpay` and subscribe to payment events such as
   `payment.authorized`, `payment.failed`, `payment.captured`, and `order.paid`.
4. Redeploy the menu project after setting the variables. If `DATABASE_URL` selects a MySQL
   system schema or the database user cannot create tables, checkout returns a configuration
   error instead of accepting payment without durable order storage.

The checkout now requires a valid Razorpay signature and confirms the amount against the
server-recorded Razorpay order before saving. The former browser-side signing fallback has been
removed because a secret embedded in client code cannot verify a payment. Use the Node.js runtime
on Vercel for these MySQL-backed routes; the MySQL TCP driver is not for Cloudflare Workers.

#### TiDB Cloud setup

For TiDB Cloud Starter/Essential public endpoints:

1. In TiDB Cloud SQL Editor, create a dedicated application database:

   ```sql
   CREATE DATABASE taj_ar_orders;
   ```

2. In TiDB Cloud **Connect**, select `taj_ar_orders` as the database (not `sys`) and use its
   provided host, port, and username to set the Vercel `DATABASE_URL`:

   ```text
   mysql://USERNAME:URL_ENCODED_PASSWORD@HOST:4000/taj_ar_orders
   ```

   Use the actual values shown by TiDB Cloud. URL-encode special characters in the password.
3. Download the CA certificate from the TiDB Cloud connection dialog. Set Vercel's
   `MYSQL_SSL_CA` environment variable to the **contents** of that PEM certificate, including
   the `BEGIN CERTIFICATE` and `END CERTIFICATE` lines—not the local path to the downloaded file.
   The application verifies the server certificate and connects over TLS.
4. Redeploy `ar-taj`. The application creates its order and payment-history tables in
   `taj_ar_orders` on first request. The TiDB user needs permission to create and modify tables.

The connection dialog's database selection is important: using `/sys` at the end of
`DATABASE_URL` targets TiDB's system schema, not the application database.

## Cloudflare Deployment

The app is deployed as a Cloudflare Worker through OpenNext. Model files are served from a
public Cloudflare R2 bucket: Workers static assets have a 25 MiB per-file limit, and some of
the iPhone USDZ models exceed that limit. The Worker build removes its bundled copy of
`public/models` only after the model URL and bucket configuration have been validated; the
original files remain in `public/models` and are uploaded separately to R2.

1. Authenticate Wrangler with `npx wrangler login`.
2. Create an R2 bucket, for example `npx wrangler r2 bucket create taj-ar-models`.
3. In the Cloudflare dashboard, enable public access for the bucket and connect a custom
   domain such as `models.example.com`. Use the bucket's domain root, without a path.
   Add a Cache Rule for that hostname so GLB/USDZ files are eligible for edge caching; the
   uploaded objects already carry a one-year immutable `Cache-Control` header.
4. Set the bucket name and HTTPS custom domain in the shell or your CI environment:

   ```powershell
   $env:MODEL_R2_BUCKET = "taj-ar-models"
   $env:NEXT_PUBLIC_MODEL_BASE_URL = "https://models.example.com"
   ```

5. Upload the models once, and again whenever model files change:

   ```powershell
   npm run cf:upload-models
   ```

   This configures read-only CORS for the public model files and uploads them with immutable
   cache headers. The CORS policy allows public GET/HEAD requests from browsers.
6. Build a local Cloudflare preview with `npm run preview`, then deploy with `npm run deploy`.
   Keep both environment variables set for every Cloudflare build so the browser bundle points
   at the R2 custom domain.

The catalog defaults to same-origin `/models/...` paths for local development. The public
production model URL is set at build time by `NEXT_PUBLIC_MODEL_BASE_URL`.

## Folder Structure

```text
src/
  app/                     Next.js app router entrypoints and global styles
  components/
    menu/                  Premium shell, category navigation, metadata panels
    rendering/             Shared stage component used by all render engines
  hooks/                   Device capability hooks
  lib/
    ar/                    Capability detection, asset selection, engine resolution, Three.js core
    menu/                  Menu catalog and typed metadata
public/
  models/                  GLB assets for viewer + WebXR
    <dish-slug>/
      low/                 Small, fast first-render model
      mid/                 Balanced detail model
      high/                Final-detail model
  models/usdz/
    <dish-slug>/
      low/                 USDZ for fast iPhone Quick Look launch
      mid/                 Balanced-detail USDZ
      high/                Final-detail USDZ
```

## Asset Pipeline

Each dish is defined once in `src/lib/menu/catalog.ts` and maps to:

- `assets.glbVariants.low`, `.mid`, and `.high` for progressive WebXR and 3D viewer loading
- `assets.usdzVariants.low`, `.mid`, and `.high` for iPhone Apple Quick Look
- `assets.glb` as a backwards-compatible fallback while quality variants are being prepared
- `assets.usdz` as a backwards-compatible Quick Look fallback
- a procedural fallback if the GLB is missing or still in production

The first available model is displayed immediately. The next configured quality is loaded in the
background and replaces it when ready, continuing in low → mid → high order. A failed or
not-yet-added quality is skipped, and existing `assets.glb` URLs remain supported.

Add GLB files under `public/models/<dish-slug>/<quality>/`, using the corresponding dish's model
filename. For example:

```text
public/models/garden-citrus-salad/low/garden-citrus-salad.glb
public/models/garden-citrus-salad/mid/garden-citrus-salad.glb
public/models/garden-citrus-salad/high/garden-citrus-salad.glb
```

For iPhone Quick Look, add USDZ versions under `public/models/usdz/<dish-slug>/<quality>/`.
Quick Look opens the lowest available file immediately. The app downloads the next USDZ versions
in order and uses the highest successfully loaded URL on the next launch; iOS Quick Look cannot
replace a model inside an already-open native session.

```text
public/models/usdz/garden-citrus-salad/low/garden-citrus-salad.usdz
public/models/usdz/garden-citrus-salad/mid/garden-citrus-salad.usdz
public/models/usdz/garden-citrus-salad/high/garden-citrus-salad.usdz
```

Set the matching URLs in that dish's asset variants in `src/lib/menu/catalog.ts`:

```ts
glbVariants: {
  low: "/models/garden-citrus-salad/low/garden-citrus-salad.glb",
  mid: "/models/garden-citrus-salad/mid/garden-citrus-salad.glb",
  high: "/models/garden-citrus-salad/high/garden-citrus-salad.glb"
},
usdzVariants: {
  low: "/models/usdz/garden-citrus-salad/low/garden-citrus-salad.usdz",
  mid: "/models/usdz/garden-citrus-salad/mid/garden-citrus-salad.usdz",
  high: "/models/usdz/garden-citrus-salad/high/garden-citrus-salad.usdz"
}
```

Adjacent dishes and background warming preload only the first configured quality. Use new filenames
when replacing deployed models because model URLs are cached as immutable static assets.

`Caramel Dessert Cup` is intentionally shipped as a procedural placeholder so the experience remains complete while production assets are prepared.

## iOS Quick Look

The Quick Look bridge is already wired in, but native iPhone AR only becomes launchable when USDZ
files are added and `usdzReady` is enabled for that dish in `src/lib/menu/catalog.ts`.

Example:

```text
public/models/usdz/garden-citrus-salad/low/garden-citrus-salad.usdz
public/models/usdz/garden-citrus-salad/mid/garden-citrus-salad.usdz
public/models/usdz/garden-citrus-salad/high/garden-citrus-salad.usdz
```

Once `usdzReady` is flipped to `true` for a dish in `src/lib/menu/catalog.ts`, the iOS CTA automatically changes from a prepared state to a live Quick Look launcher.

## Ordering and Kitchen Dispatch

The dish footer includes a table-service checkout that captures:

- table/chair location, with the chair optional (`5A` or `5`)
- customer name and mobile number
- dish, quantity, and half/full plate selection

The `POST /api/orders` route accepts only a complete payload whose `paymentStatus` is `paid`. It creates an order ID and forwards the finalized order to the mobile kitchen through `KITCHEN_WEBHOOK_URL`. Configure that variable in the deployment environment before enabling ordering in production. The kitchen endpoint should return a 2xx response after it has accepted the order.

The payment screen currently acts as the payment-provider adapter boundary. Replace its success callback with the provider's verified success/webhook flow before production, then call `/api/orders` only after that verification. Do not mark an order paid from an untrusted client-side value in a live deployment.

<!-- run shear link

 & "C:\Users\Abadur\Downloads\cloudflared.exe" tunnel --url http://localhost:3000 --protocol http2

 -->

npm.cmd run build

npm run dev

Validation is clean: lint, typecheck, and build all pass.
