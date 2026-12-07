import type { NextConfig } from "next";

const apiOrigin = (process.env.API_ORIGIN ?? "http://127.0.0.1:4000").replace(/\/$/, "");

const config: NextConfig = {
  agentRules: false,
  poweredByHeader: false,
  compress: false,
  skipTrailingSlashRedirect: true,
  skipProxyUrlNormalize: true,
  output: "standalone",
  experimental: {
    proxyClientMaxBodySize: 256 * 1024 * 1024,
    proxyTimeout: 120_000
  },
  async rewrites() {
    return [
      { source: "/api/v1/:path*", destination: apiOrigin + "/api/v1/:path*" },
      { source: "/api/docs-json", destination: apiOrigin + "/api/docs-json" }
    ];
  }
};

export default config;
