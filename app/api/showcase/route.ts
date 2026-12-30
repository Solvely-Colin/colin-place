import { getShowcase, showcaseResponse } from "../../lib/showcase";

export const dynamic = "force-dynamic";

export async function GET() {
  return showcaseResponse(await getShowcase());
}
