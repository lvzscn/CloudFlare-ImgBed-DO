# imgbed-files-do

Durable Object (SQLite) file storage for the CloudFlare-ImgBed DO channel.
One DO instance (`imgbed-files`) holds every image's bytes; ImgBed's normal
metadata database (KV `img_url` or D1) still holds the file records.

Deploy (once, from this directory):

```bash
npx wrangler deploy
```

Then bind the created namespace to the ImgBed Pages project as variable
`IMG_FILES` (dashboard: Settings > Bindings > Durable Object). Full steps,
free-plan limits and known limitations: see `../DEPLOY-DO.md`.
