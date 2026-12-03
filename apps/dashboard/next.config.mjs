/** @type {import('next').NextConfig} */
const nextConfig = {
  // @telemnl/shared is published as TypeScript source (no build step); let
  // Next transpile it as part of the app build.
  transpilePackages: ["@telemnl/shared"],
  serverExternalPackages: ["postgres"],
};

export default nextConfig;
