import type { NextConfig } from "next";

/**
 * Standard browser security headers on every response (pages and APIs).
 * Added after the first full check showed them missing.
 *
 * Not set yet: Content-Security-Policy. A strict one needs per-request nonces to work with Next.js
 * inline scripts, so it is added together with the chat page, where it can be tested in a browser.
 */
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },                 // never guess a file's type
  { key: "X-Frame-Options", value: "DENY" },                           // nobody may put this site in an iframe (clickjacking)
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },// do not leak full URLs to other sites
  { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=(), payment=()" }, // microphone kept for voice ordering
];

const nextConfig: NextConfig = {
  poweredByHeader: false,                                              // do not advertise the framework
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
