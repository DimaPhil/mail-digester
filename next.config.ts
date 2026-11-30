import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Leave room beyond the 24 MiB API limit so the route can report a 413
  // before Next truncates the proxy body stream.
  experimental: { proxyClientMaxBodySize: "25mb" },
  output: "standalone",
  serverExternalPackages: ["better-sqlite3"],
};

export default nextConfig;
