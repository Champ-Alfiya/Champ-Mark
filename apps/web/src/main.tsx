import { StrictMode, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Navigate, RouterProvider } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Layout } from "./components/Layout";
import { Loading, Pending } from "./components/States";
import "./styles.css";

const Overview = lazy(() => import("./pages/Overview"));
const Tests = lazy(() => import("./pages/Tests"));

const page = (el: React.ReactNode) => <Suspense fallback={<Loading what="the page" />}>{el}</Suspense>;

const router = createBrowserRouter([{
  path: "/", element: <Layout />,
  children: [
    { index: true, element: page(<Overview />) },
    { path: "tests/:suite?/:task?", element: page(<Tests />) },
    { path: "planning", element: <Navigate to="/?sheet=BIGPLAN" replace /> },   // planning lives in its use-case popup
    { path: "models", element: <Pending title="Models" /> },
    { path: "choose", element: <Pending title="Help me choose" /> },
    { path: "decisions", element: <Pending title="Decision models" /> },
    { path: "cost", element: <Pending title="Cost calculator" /> },
    { path: "notes", element: <Pending title="Team notes" /> },
    { path: "*", element: <div className="state"><b>Page not found.</b> <a href="/">Go to the overview</a></div> },
  ],
}]);

const qc = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } } });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={qc}><RouterProvider router={router} /></QueryClientProvider>
  </StrictMode>,
);
