import React from "react";
import { ccc, Provider, useCcc, useSigner } from "@ckb-ccc/connector-react";

/*
  The CCC connector itself. Loaded lazily by wallet.tsx so the wallet code
  never slows the first screen. JoyID Passkey first, MetaMask second, SubWallet when CCC offers it, on CKB testnet.
*/

interface BridgeState {
  address: string | null;
  walletName: string | null;
  open: () => void;
  disconnect: () => void;
  signMessage: (message: string) => Promise<{ signature: string; identity: string; signType: string }>;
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
  const signerRef = React.useRef(signer);
  signerRef.current = signer;

  React.useEffect(() => {
    onState({
      address,
      walletName: wallet?.name ?? null,
      open: () => openRef.current(),
      disconnect: () => disconnectRef.current(),
      signMessage: async (message: string) => {
        const current = signerRef.current;
        if (!current) throw new Error("Connect your wallet first, then sign.");
        const signed = await current.signMessage(message);
        return {
          signature: signed.signature,
          identity: signed.identity,
          signType: signed.signType,
        };
      },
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
        return label.includes("joy") || label.includes("metamask") || label.includes("subwallet");
      }}
    >
      <BridgeInner onState={onState} />
    </Provider>
  );
}
