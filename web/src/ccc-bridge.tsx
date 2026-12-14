import React from "react";
import { ccc, Provider, useCcc, useSigner } from "@ckb-ccc/connector-react";

/*
  The CCC connector itself. Loaded lazily by wallet.tsx so the wallet code
  never slows the first screen. JoyID Passkey and MetaMask are the only
  signers offered, on CKB testnet.
*/

interface BridgeState {
  address: string | null;
  walletName: string | null;
  open: () => void;
  disconnect: () => void;
}

function BridgeInner({ onState }: { onState: (s: BridgeState) => void }) {
  const { open, disconnect, wallet } = useCcc();
  const signer = useSigner();
  const [address, setAddress] = React.useState<string | null>(null);

  React.useEffect(() => {
    let live = true;
    if (!signer) {
      setAddress(null);
      return;
    }
    signer
      .getRecommendedAddress()
      .then((a) => {
        if (live) setAddress(a);
      })
      .catch(() => {
        if (live) setAddress(null);
      });
    return () => {
      live = false;
    };
  }, [signer]);

  const openRef = React.useRef(open);
  openRef.current = open;
  const disconnectRef = React.useRef(disconnect);
  disconnectRef.current = disconnect;

  React.useEffect(() => {
    onState({
      address,
      walletName: wallet?.name ?? null,
      open: () => openRef.current(),
      disconnect: () => disconnectRef.current(),
    });
  }, [address, wallet?.name, onState]);

  return null;
}

export default function CccBridge({ onState }: { onState: (s: BridgeState) => void }) {
  const testnet = React.useMemo(() => new ccc.ClientPublicTestnet(), []);
  return (
    <Provider
      name="Raba"
      icon="/raba-logo.svg"
      defaultClient={testnet}
      signerFilter={async (signerInfo, wallet) => {
        const label = `${wallet.name} ${signerInfo.name}`.toLowerCase();
        return label.includes("joy") || label.includes("metamask");
      }}
    >
      <BridgeInner onState={onState} />
    </Provider>
  );
}
