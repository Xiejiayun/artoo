import { catalogFixture, skillArchive } from "../../../packages/testkit/dist/skill-archive.js";

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin === "https://skills.sh" && url.pathname === "/api/search") {
    return Response.json({ skills: url.searchParams.get("q") === "acceptance notes" ? [catalogFixture] : [] });
  }
  if (url.origin === "https://codeload.github.com") {
    return url.pathname === `/${catalogFixture.source}/zip/HEAD`
      ? new Response(skillArchive())
      : new Response(null, { status: 404 });
  }
  return originalFetch(input, options);
};
