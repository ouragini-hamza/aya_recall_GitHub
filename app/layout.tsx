import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "وِرد — تدريب التسميع",
  description: "واجهة عربية محلية لتدريب تسميع القرآن، مع توضيح حدود التقييم الآلي."
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ar" dir="rtl">
      <body>{children}</body>
    </html>
  );
}
