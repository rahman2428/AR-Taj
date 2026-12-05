import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { KitchenDashboard } from "@/components/kitchen/kitchen-dashboard";

export const metadata: Metadata = {
  title: "Mobile Kitchen Unit | Cinematic AR Restaurant",
  description: "Real-time kitchen order board and prep management display for staff."
};

export default function KitchenPage() {
  if (process.env.NODE_ENV === "production") {
    redirect("https://ar-taj-kitchen.vercel.app");
  }

  return <KitchenDashboard />;
}
