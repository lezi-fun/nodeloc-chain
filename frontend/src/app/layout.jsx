export const viewport = { themeColor: '#0b1116' };
export const metadata = { icons: { icon: '/icon.svg' } };

export default function Root({ children }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
