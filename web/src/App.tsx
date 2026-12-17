import React from "react";
import { onDemoModeChange } from "./api";
import { DemoNotice, Footer, Header } from "./components/ui";
import Create from "./pages/Create";
import Docs from "./pages/Docs";
import GroupPage from "./pages/Group";
import Home from "./pages/Home";
import MyGroups from "./pages/MyGroups";
import ProofPage from "./pages/Proof";

function useRoute(): string {
  const [route, setRoute] = React.useState(() => window.location.hash.replace(/^#/, "") || "/");
  React.useEffect(() => {
    const onChange = () => {
      setRoute(window.location.hash.replace(/^#/, "") || "/");
      window.scrollTo({ top: 0 });
    };
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

export default function App() {
  const route = useRoute();
  const [demo, setDemo] = React.useState(false);
  React.useEffect(() => onDemoModeChange(setDemo), []);

  const groupMatch = route.match(/^\/group\/(.+)$/);
  const proofMatch = route.match(/^\/proof\/(.+)$/);

  return (
    <div className="flex min-h-screen flex-col">
      <Header route={route} />
      <DemoNotice demo={demo} />
      <div key={route} className="page-enter flex-1">
        {route === "/" && <Home />}
        {route === "/create" && <Create />}
        {route === "/my-groups" && <MyGroups />}
        {route === "/docs" && <Docs />}
        {groupMatch && <GroupPage key={groupMatch[1]} id={decodeURIComponent(groupMatch[1])} />}
        {proofMatch && <ProofPage key={proofMatch[1]} id={decodeURIComponent(proofMatch[1])} />}
        {route !== "/" && route !== "/create" && route !== "/my-groups" && route !== "/docs" && !groupMatch && !proofMatch && (
          <main className="mx-auto max-w-3xl px-4 py-16 text-center">
            <h1 className="font-display text-3xl font-black uppercase text-pine-ink">Page not found</h1>
            <p className="mt-3 text-pine-ink/70">That page does not exist. The live group is on the home page.</p>
            <button
              onClick={() => (window.location.hash = "/")}
              className="press mt-6 rounded-none bg-pine px-6 py-3 font-bold text-cream shadow-[4px_4px_0_#02120b] hover:bg-pine-deep"
            >
              Go home
            </button>
          </main>
        )}
      </div>
      <Footer />
    </div>
  );
}
