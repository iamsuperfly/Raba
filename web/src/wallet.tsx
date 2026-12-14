import React from "react";

/*
  Wallet connect through CCC on CKB testnet, JoyID Passkey first and
  MetaMask second. The CCC code loads in the background so the app itself
  stays light and readable with no wallet connected. The connected address
  is the identity sent to the Raba service as employer, runner, or claimant.
*/

export interface WalletState {
  address: string | null;
  walletName: string | null;
  connect: () => void;
  disconnect: () => void;
}

const WalletContext = React.createContext<WalletState>({
  address: null,
  walletName: null,
  connect: () => {},
  disconnect: () => {},
});

export function useWallet(): WalletState {
  return React.useContext(WalletContext);
}

interface BridgeState {
  address: string | null;
  walletName: string | null;
  open: () => void;
  disconnect: () => void;
}

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const [bridge, setBridge] = React.useState<BridgeState | null>(null);
  const [wantOpen, setWantOpen] = React.useState(false);
  const [Bridge, setBridgeComponent] = React.useState<React.ComponentType<{
    onState: (s: BridgeState) => void;
  }> | null>(null);

  React.useEffect(() => {
    let live = true;
    import("./ccc-bridge").then((mod) => {
      if (live) setBridgeComponent(() => mod.default);
    });
    return () => {
      live = false;
    };
  }, []);

  const onState = React.useCallback((s: BridgeState) => {
    setBridge((prev) =>
      prev && prev.address === s.address && prev.walletName === s.walletName ? prev : s,
    );
  }, []);

  React.useEffect(() => {
    if (wantOpen && bridge) {
      bridge.open();
      setWantOpen(false);
    }
  }, [wantOpen, bridge]);

  const value: WalletState = {
    address: bridge?.address ?? null,
    walletName: bridge?.walletName ?? null,
    connect: () => (bridge ? bridge.open() : setWantOpen(true)),
    disconnect: () => bridge?.disconnect(),
  };

  return (
    <WalletContext.Provider value={value}>
      {Bridge && <Bridge onState={onState} />}
      {children}
    </WalletContext.Provider>
  );
}
