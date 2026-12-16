import React from "react";
import { api } from "./api";

/*
  Two ways in, test wallet first.

  1. Get test wallet, one click. A wallet is generated in this
     browser and stored in this browser only. No key is ever shown,
     downloaded, exported or recovered anywhere in the app. It is
     test money on CKB testnet, labelled that way everywhere it
     appears. It signs its own money-moving actions in the browser.
  2. Connect an existing wallet through CCC on CKB testnet, JoyID
     Passkey first, MetaMask and SubWallet when CCC offers them.
     The CCC code loads in the background so the app stays light.

  Either way, opening or connecting a wallet tops it up
  automatically to 10001 test TUSD, at most once every 24 hours,
  with no signature to receive. Money-moving actions stay signed.
*/

export interface WalletSignature {
  signature: string;
  identity: string;
  signType: string;
}

export type SignMessage = (message: string) => Promise<WalletSignature>;
export type WalletKind = "test" | "connected" | null;

export interface WalletState {
  address: string | null;
  walletName: string | null;
  kind: WalletKind;
  hasTestWallet: boolean;
  getTestWallet: () => Promise<void>;
  connect: () => void;
  disconnect: () => void;
  signMessage: SignMessage;
  // Auto top-up runs on connect and on open. topUpVersion rises
  // after each finished check so panels can refresh their balance.
  topUpVersion: number;
  topUpMessage: string | null;
}

const WalletContext = React.createContext<WalletState>({
  address: null,
  walletName: null,
  kind: null,
  hasTestWallet: false,
  getTestWallet: async () => {},
  connect: () => {},
  disconnect: () => {},
  signMessage: async () => {
    throw new Error("Get a test wallet or connect your wallet first, then sign.");
  },
  topUpVersion: 0,
  topUpMessage: null,
});

export function useWallet(): WalletState {
  return React.useContext(WalletContext);
}

interface BridgeState {
  address: string | null;
  walletName: string | null;
  open: () => void;
  disconnect: () => void;
  signMessage: SignMessage;
}

const TEST_WALLET_KEY = "raba-test-wallet-v1";
const ACTIVE_KIND_KEY = "raba-wallet-kind-v1";
// secp256k1 curve order. A generated key must sit below it.
const CURVE_ORDER =
  0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

interface StoredTestWallet {
  key: string;
  address: string;
  createdAt: number;
}

function loadStoredTestWallet(): StoredTestWallet | null {
  try {
    const raw = window.localStorage.getItem(TEST_WALLET_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredTestWallet>;
    if (
      typeof parsed.key === "string" &&
      /^[0-9a-f]{64}$/.test(parsed.key) &&
      typeof parsed.address === "string" &&
      parsed.address.startsWith("ckt1")
    ) {
      return {
        key: parsed.key,
        address: parsed.address,
        createdAt: Number(parsed.createdAt ?? 0),
      };
    }
  } catch {
    // Storage unavailable or unreadable. A fresh test wallet can
    // still be generated for this session.
  }
  return null;
}

function generateKeyHex(): string {
  for (;;) {
    const bytes = new Uint8Array(32);
    window.crypto.getRandomValues(bytes);
    const value = BigInt(
      "0x" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join(""),
    );
    if (value > 0n && value < CURVE_ORDER) {
      return value.toString(16).padStart(64, "0");
    }
  }
}

export function WalletProvider({ children }: { children: React.ReactNode }) {
  const [bridge, setBridge] = React.useState<BridgeState | null>(null);
  const [wantOpen, setWantOpen] = React.useState(false);
  const [Bridge, setBridgeComponent] = React.useState<React.ComponentType<{
    onState: (s: BridgeState) => void;
  }> | null>(null);
  const [kind, setKind] = React.useState<WalletKind>(null);
  const [testWallet, setTestWallet] = React.useState<StoredTestWallet | null>(
    null,
  );
  const testSignRef = React.useRef<SignMessage | null>(null);
  const [topUpVersion, setTopUpVersion] = React.useState(0);
  const [topUpMessage, setTopUpMessage] = React.useState<string | null>(null);
  const topUpAttempted = React.useRef(new Set<string>());

  React.useEffect(() => {
    let live = true;
    import("./ccc-bridge").then((mod) => {
      if (live) setBridgeComponent(() => mod.default);
    });
    return () => {
      live = false;
    };
  }, []);

  const activateTestWallet = React.useCallback(
    async (stored: StoredTestWallet) => {
      const mod = await import("./ccc-bridge");
      const signer = await mod.testWalletSigner(stored.key);
      testSignRef.current = signer.signMessage;
      setTestWallet({ ...stored, address: signer.address });
      setKind("test");
      try {
        window.localStorage.setItem(ACTIVE_KIND_KEY, "test");
      } catch {
        // Session-only wallet still works.
      }
    },
    [],
  );

  // On open, resume whichever wallet was active in this browser.
  React.useEffect(() => {
    const stored = loadStoredTestWallet();
    if (stored) setTestWallet(stored);
    let active: string | null = null;
    try {
      active = window.localStorage.getItem(ACTIVE_KIND_KEY);
    } catch {
      active = null;
    }
    if (active === "test" && stored) {
      void activateTestWallet(stored);
    } else if (active === "connected") {
      setKind("connected");
    }
    // Runs once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const getTestWallet = React.useCallback(async () => {
    const existing = loadStoredTestWallet() ?? testWallet;
    if (existing) {
      await activateTestWallet(existing);
      return;
    }
    const key = generateKeyHex();
    const mod = await import("./ccc-bridge");
    const signer = await mod.testWalletSigner(key);
    const stored: StoredTestWallet = {
      key,
      address: signer.address,
      createdAt: Date.now(),
    };
    try {
      window.localStorage.setItem(TEST_WALLET_KEY, JSON.stringify(stored));
    } catch {
      // Storage blocked: the wallet lives for this session only,
      // which the label already says plainly.
    }
    testSignRef.current = signer.signMessage;
    setTestWallet(stored);
    setKind("test");
    try {
      window.localStorage.setItem(ACTIVE_KIND_KEY, "test");
    } catch {
      // Session-only wallet still works.
    }
  }, [activateTestWallet, testWallet]);

  const onState = React.useCallback((s: BridgeState) => {
    setBridge((prev) =>
      prev && prev.address === s.address && prev.walletName === s.walletName
        ? prev
        : s,
    );
  }, []);

  React.useEffect(() => {
    if (wantOpen && bridge) {
      bridge.open();
      setWantOpen(false);
    }
  }, [wantOpen, bridge]);

  // A connected wallet arriving after the user asked to connect
  // becomes the active wallet.
  const wantConnected = React.useRef(false);
  React.useEffect(() => {
    if (wantConnected.current && bridge?.address) {
      wantConnected.current = false;
      setKind("connected");
      try {
        window.localStorage.setItem(ACTIVE_KIND_KEY, "connected");
      } catch {
        // Session-only choice still works.
      }
    }
  }, [bridge?.address]);

  const address =
    kind === "test"
      ? (testWallet?.address ?? null)
      : kind === "connected"
        ? (bridge?.address ?? null)
        : null;

  // Auto top-up on connect and on open, once per address per
  // session here, and at most once every 24 hours on the service.
  React.useEffect(() => {
    if (!address || topUpAttempted.current.has(address)) return;
    topUpAttempted.current.add(address);
    let live = true;
    api
      .autoTopUp(address)
      .then((result) => {
        if (!live) return;
        setTopUpMessage(
          result.toppedUpCents > 0
            ? `Topped up automatically to 10001 test TUSD. No signature needed to receive test money.`
            : null,
        );
        setTopUpVersion((v) => v + 1);
      })
      .catch((error: unknown) => {
        if (!live) return;
        topUpAttempted.current.delete(address);
        setTopUpMessage(
          error instanceof Error
            ? error.message
            : "The automatic test TUSD top-up could not be sent yet.",
        );
        setTopUpVersion((v) => v + 1);
      });
    return () => {
      live = false;
    };
  }, [address]);

  const value: WalletState = {
    address,
    walletName:
      kind === "test"
        ? "Test wallet"
        : kind === "connected"
          ? (bridge?.walletName ?? null)
          : null,
    kind,
    hasTestWallet: Boolean(testWallet),
    getTestWallet,
    connect: () => {
      wantConnected.current = true;
      if (bridge?.address) {
        wantConnected.current = false;
        setKind("connected");
        try {
          window.localStorage.setItem(ACTIVE_KIND_KEY, "connected");
        } catch {
          // Session-only choice still works.
        }
        return;
      }
      if (bridge) bridge.open();
      else setWantOpen(true);
    },
    disconnect: () => {
      if (kind === "connected") bridge?.disconnect();
      setKind(null);
      setTopUpMessage(null);
      try {
        window.localStorage.removeItem(ACTIVE_KIND_KEY);
      } catch {
        // Nothing stored, nothing to clear.
      }
    },
    signMessage: async (message: string) => {
      if (kind === "test") {
        if (!testSignRef.current) {
          throw new Error("Your test wallet is still loading. Try again.");
        }
        return testSignRef.current(message);
      }
      if (kind === "connected" && bridge) return bridge.signMessage(message);
      throw new Error("Get a test wallet or connect your wallet first, then sign.");
    },
    topUpVersion,
    topUpMessage,
  };

  return (
    <WalletContext.Provider value={value}>
      {Bridge && <Bridge onState={onState} />}
      {children}
    </WalletContext.Provider>
  );
}
