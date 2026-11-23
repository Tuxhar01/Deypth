/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: [
    '@ghostwriter/core',
    '@ghostwriter/pipeline',
    '@ghostwriter/providers',
    '@ghostwriter/verification',
  ],
};

export default nextConfig;
