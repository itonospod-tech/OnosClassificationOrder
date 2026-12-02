import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';

/**
 * PR #77 debt D9. `PriceVisibilityInterceptor` hides price by object KEY, so it cannot see inside a response
 * that is a string (CSV, text export), a file/stream, or written straight to the raw reply. Each such route
 * must have been checked by a person: either it carries no price, or it drops the price columns itself for
 * PRICE_HIDDEN_ROLES. A NEW one fails this test until it is reviewed and added below with the reason.
 */
const REVIEWED: Record<string, string> = {
  // Product images on disk (`/product-configs/images/:folder/:filename`): pictures, no price.
  'modules/product-config/product-config.controller.ts#StreamableFile': 'product image file, no price',
  // CEO report chart PNG on the agent API (agent key, not a staff role): an image of CEO numbers, no staff reader.
  'modules/agent-api/agent-api.controller.ts#@Res(': 'agent API chart image, agent key only',
  // Zalo chat proxy: sets/clears the session cookie, returns `{ success }` objects.
  'modules/zalo-chat/zalo-chat.controller.ts#@Res(': 'cookie only, JSON body',
};

const RAW_MARKERS = ['StreamableFile', '@Res(', 'Promise<string>', 'Promise<Buffer>', 'text/csv'];

function controllers(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return controllers(p);
    return e.name.endsWith('.controller.ts') ? [p] : [];
  });
}

it('every route with a raw (string / file / reply) response has been reviewed for price columns', () => {
  const root = join(__dirname, '..');
  const found: string[] = [];
  for (const file of controllers(root)) {
    const src = readFileSync(file, 'utf8');
    const rel = relative(root, file).replace(/\\/g, '/');
    for (const m of RAW_MARKERS) if (src.includes(m)) found.push(`${rel}#${m}`);
  }
  const unreviewed = found.filter((k) => !(k in REVIEWED));
  expect(unreviewed).toEqual([]);
  // A reviewed entry that no longer exists is removed from the list, so the list stays true.
  expect(Object.keys(REVIEWED).filter((k) => !found.includes(k))).toEqual([]);
});
