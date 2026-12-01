import type { Metadata } from "next";

import "./globals.css";

export const metadata: Metadata = {
  title: "Two-Year Forecast",
  description: "Pull a company's fundamentals, value it today, and simulate where the price could be in two years.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body>{children}</body>
    </html>
  );
}
