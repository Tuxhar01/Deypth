/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: [
    '@ghostwriter/core',
    '@ghostwriter/db',
    '@ghostwriter/pipeline',
    '@ghostwriter/providers',
    '@ghostwriter/verification',
  ],
};

export default nextConfig;
