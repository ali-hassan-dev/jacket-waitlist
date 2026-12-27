import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ClaimPage } from "./claim.tsx";
import { ShopPage } from "./shop.tsx";
import "./style.css";

const token = /^\/claim\/([^/]+)\/?$/.exec(location.pathname)?.[1];

createRoot(document.getElementById("root")!).render(
  <StrictMode>{token ? <ClaimPage token={token} /> : <ShopPage />}</StrictMode>,
);
