import { useEffect, useRef, useState } from "react";
import {
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  AppState,
  Modal,
  SafeAreaView,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Notifications from "expo-notifications";

// ─── Notifications Setup ───────────────────────────────────────────────────
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});
// ─── Solana RPC ────────────────────────────────────────────────────────────
const RPC = "https://api.mainnet-beta.solana.com";

const rpc = async (method: string, params: any[]) => {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = await res.json();
  if (json.error) throw new Error(json.error.message);
  return json.result;
};

const getBalance = async (addr: string): Promise<number> => {
  const result = await rpc("getBalance", [addr]);
  return result.value / 1_000_000_000;
};

const getLatestSignature = async (addr: string): Promise<string | null> => {
  const sigs = await rpc("getSignaturesForAddress", [addr, { limit: 1 }]);
  return sigs.length > 0 ? sigs[0].signature : null;
};

// ─── Types ─────────────────────────────────────────────────────────────────
type Wallet = {
  address: string;
  label: string;
  balance: number | null;
  lastSig: string | null;
};

type TxAlert = {
  id: string;
  walletLabel: string;
  walletAddress: string;
  sig: string;
  time: number;
  message: string;
};

// ─── Helpers ───────────────────────────────────────────────────────────────
const short = (s: string, n = 6) => `${s.slice(0, n)}...${s.slice(-n)}`;

const timeAgo = (ts: number) => {
  const sec = Math.floor(Date.now() / 1000 - ts);
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
};

const isValidSolanaAddress = (addr: string) =>
  /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr.trim());

// ─── Main App ──────────────────────────────────────────────────────────────
export default function App() {
  const [wallets, setWallets] = useState<Wallet[]>([]);
  const [alerts, setAlerts] = useState<TxAlert[]>([]);
  const [modalVisible, setModalVisible] = useState(false);
  const [newAddress, setNewAddress] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [activeTab, setActiveTab] = useState<"wallets" | "alerts">("wallets");
  const appState = useRef(AppState.currentState);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const walletsRef = useRef(wallets);
  const alertsRef = useRef(alerts);

  useEffect(() => { walletsRef.current = wallets; }, [wallets]);
  useEffect(() => { alertsRef.current = alerts; }, [alerts]);

  useEffect(() => {
    loadData();
    requestNotificationPermission();
  }, []);

  useEffect(() => {
    if (intervalRef.current) clearInterval(intervalRef.current);
    intervalRef.current = setInterval(checkAllWallets, 30000);

    const sub = AppState.addEventListener("change", (nextState) => {
      if (appState.current.match(/inactive|background/) && nextState === "active") {
        checkAllWallets();
      }
      appState.current = nextState;
    });

    return () => {
      sub.remove();
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [wallets]);

  const requestNotificationPermission = async () => {
    const { status } = await Notifications.requestPermissionsAsync();
    if (status !== "granted") {
      Alert.alert("Notifications Disabled", "Enable notifications to get wallet alerts.");
    }
  };

  const loadData = async () => {
    try {
      const savedWallets = await AsyncStorage.getItem("wallets");
      const savedAlerts = await AsyncStorage.getItem("alerts");
      if (savedWallets) setWallets(JSON.parse(savedWallets));
      if (savedAlerts) setAlerts(JSON.parse(savedAlerts));
    } catch (e) {
      console.error("Load error:", e);
    }
  };

  const saveWallets = async (updated: Wallet[]) => {
    setWallets(updated);
    await AsyncStorage.setItem("wallets", JSON.stringify(updated));
  };

  const saveAlerts = async (updated: TxAlert[]) => {
    setAlerts(updated);
    await AsyncStorage.setItem("alerts", JSON.stringify(updated));
  };

  const addWallet = async () => {
    const addr = newAddress.trim();
    const label = newLabel.trim() || "My Wallet";

    if (!isValidSolanaAddress(addr)) {
      Alert.alert("Invalid Address", "Please enter a valid Solana address.");
      return;
    }

    if (walletsRef.current.find((w) => w.address === addr)) {
      Alert.alert("Already Added", "This wallet is already being tracked.");
      return;
    }

    try {
      const [balance, lastSig] = await Promise.all([
        getBalance(addr),
        getLatestSignature(addr),
      ]);

      const newWallet: Wallet = { address: addr, label, balance, lastSig };
      const updated = [...walletsRef.current, newWallet];
      await saveWallets(updated);
      setModalVisible(false);
      setNewAddress("");
      setNewLabel("");
    } catch (e) {
      Alert.alert("Error", "Could not fetch wallet. Check the address.");
    }
  };

  const removeWallet = (address: string) => {
    Alert.alert("Remove Wallet", "Stop tracking this wallet?", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove", style: "destructive",
        onPress: async () => {
          const updated = walletsRef.current.filter((w) => w.address !== address);
          await saveWallets(updated);
        },
      },
    ]);
  };

  const checkAllWallets = async () => {
    const currentWallets = walletsRef.current;
    if (currentWallets.length === 0) return;

    const updatedWallets = [...currentWallets];
    const newAlerts: TxAlert[] = [];

    for (let i = 0; i < updatedWallets.length; i++) {
      const wallet = updatedWallets[i];
      try {
        const [latestSig, newBalance] = await Promise.all([
          getLatestSignature(wallet.address),
          getBalance(wallet.address),
        ]);

        updatedWallets[i] = { ...wallet, balance: newBalance };

        if (latestSig && latestSig !== wallet.lastSig) {
          updatedWallets[i].lastSig = latestSig;

          const message = `New activity detected on ${wallet.label}`;

          await Notifications.scheduleNotificationAsync({
            content: {
              title: `🔔 ${wallet.label}`,
              body: message,
              data: { sig: latestSig, address: wallet.address },
            },
            trigger: null,
          });

          newAlerts.push({
            id: latestSig,
            walletLabel: wallet.label,
            walletAddress: wallet.address,
            sig: latestSig,
            time: Math.floor(Date.now() / 1000),
            message,
          });
        }
      } catch (e) {
        console.error(`Error checking ${wallet.address}:`, e);
      }
    }

    if (newAlerts.length > 0) {
      const updatedAlerts = [...newAlerts, ...alertsRef.current].slice(0, 50);
      await saveAlerts(updatedAlerts);
    }

    await saveWallets(updatedWallets);
  };

  const clearAlerts = () => {
    Alert.alert("Clear Alerts", "Delete all alerts?", [
      { text: "Cancel", style: "cancel" },
      { text: "Clear", style: "destructive", onPress: async () => saveAlerts([]) },
    ]);
  };

  return (
    <SafeAreaView style={s.safe}>
      {/* Header */}
      <View style={s.header}>
        <View>
          <Text style={s.title}>SolAlert</Text>
          <Text style={s.subtitle}>Wallet Activity Monitor</Text>
        </View>
        <View style={s.liveRow}>
          <View style={s.liveDot} />
          <Text style={s.liveText}>LIVE</Text>
        </View>
      </View>

      {/* Tabs */}
      <View style={s.tabRow}>
        <TouchableOpacity
          style={[s.tab, activeTab === "wallets" && s.tabActive]}
          onPress={() => setActiveTab("wallets")}
        >
          <Text style={[s.tabText, activeTab === "wallets" && s.tabTextActive]}>
            Wallets ({wallets.length})
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[s.tab, activeTab === "alerts" && s.tabActive]}
          onPress={() => setActiveTab("alerts")}
        >
          <Text style={[s.tabText, activeTab === "alerts" && s.tabTextActive]}>
            Alerts {alerts.length > 0 ? `(${alerts.length})` : ""}
          </Text>
        </TouchableOpacity>
      </View>

      {/* Wallets Tab */}
      {activeTab === "wallets" && (
        <ScrollView style={s.scroll}>
          {wallets.length === 0 ? (
            <View style={s.empty}>
              <Text style={s.emptyIcon}>👁️</Text>
              <Text style={s.emptyTitle}>No wallets tracked</Text>
              <Text style={s.emptySubtitle}>
                Add a wallet to start monitoring activity
              </Text>
            </View>
          ) : (
            wallets.map((wallet) => (
              <TouchableOpacity
                key={wallet.address}
                style={s.walletCard}
                onLongPress={() => removeWallet(wallet.address)}
              >
                <View style={s.walletTop}>
                  <View style={s.walletIconContainer}>
                    <Text style={s.walletIcon}>
                      {wallet.label.charAt(0).toUpperCase()}
                    </Text>
                  </View>
                  <View style={s.walletInfo}>
                    <Text style={s.walletLabel}>{wallet.label}</Text>
                    <Text style={s.walletAddress}>{short(wallet.address, 8)}</Text>
                  </View>
                  <View style={s.walletBalance}>
                    <Text style={s.balanceAmount}>
                      {wallet.balance !== null ? wallet.balance.toFixed(4) : "..."}
                    </Text>
                    <Text style={s.balanceSOL}>SOL</Text>
                  </View>
                </View>
                <Text style={s.holdHint}>Hold to remove</Text>
              </TouchableOpacity>
            ))
          )}
          <View style={{ height: 120 }} />
        </ScrollView>
      )}

      {/* Alerts Tab */}
      {activeTab === "alerts" && (
        <ScrollView style={s.scroll}>
          {alerts.length > 0 && (
            <TouchableOpacity style={s.clearBtn} onPress={clearAlerts}>
              <Text style={s.clearBtnText}>Clear All</Text>
            </TouchableOpacity>
          )}
          {alerts.length === 0 ? (
            <View style={s.empty}>
              <Text style={s.emptyIcon}>🔔</Text>
              <Text style={s.emptyTitle}>No alerts yet</Text>
              <Text style={s.emptySubtitle}>
                Alerts appear here when wallet activity is detected
              </Text>
            </View>
          ) : (
            alerts.map((alert) => (
              <View key={alert.id} style={s.alertCard}>
                <View style={s.alertLeft}>
                  <View style={s.alertDot} />
                  <View style={{ flex: 1 }}>
                    <Text style={s.alertLabel}>{alert.walletLabel}</Text>
                    <Text style={s.alertMessage}>{alert.message}</Text>
                    <Text style={s.alertSig}>{short(alert.sig, 8)}</Text>
                  </View>
                </View>
                <Text style={s.alertTime}>{timeAgo(alert.time)}</Text>
              </View>
            ))
          )}
          <View style={{ height: 120 }} />
        </ScrollView>
      )}

      {/* FAB */}
      <TouchableOpacity style={s.fab} onPress={() => setModalVisible(true)}>
        <Text style={s.fabText}>+ Add Wallet</Text>
      </TouchableOpacity>

      {/* Modal */}
      <Modal
        visible={modalVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setModalVisible(false)}
      >
        <View style={s.modalOverlay}>
          <View style={s.modalCard}>
            <Text style={s.modalTitle}>Track a Wallet</Text>

            <Text style={s.modalLabel}>Label (optional)</Text>
            <TextInput
              style={s.modalInput}
              placeholder="e.g. My Wallet, Whale Watch..."
              placeholderTextColor="#555"
              value={newLabel}
              onChangeText={setNewLabel}
            />

            <Text style={s.modalLabel}>Wallet Address</Text>
            <TextInput
              style={s.modalInput}
              placeholder="Solana wallet address..."
              placeholderTextColor="#555"
              value={newAddress}
              onChangeText={setNewAddress}
              autoCapitalize="none"
              autoCorrect={false}
            />

            <TouchableOpacity style={s.modalBtn} onPress={addWallet}>
              <Text style={s.modalBtnText}>Start Tracking</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={s.modalCancelBtn}
              onPress={() => { setModalVisible(false); setNewAddress(""); setNewLabel(""); }}
            >
              <Text style={s.modalCancelText}>Cancel</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

// ─── Styles ────────────────────────────────────────────────────────────────
const s = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#0D0D12" },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 24,
    paddingTop: 16,
    paddingBottom: 12,
  },
  title: { color: "#FFFFFF", fontSize: 28, fontWeight: "800" },
  subtitle: { color: "#6B7280", fontSize: 13, marginTop: 2 },
  liveRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#0D2B1A",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 20,
    gap: 6,
    borderWidth: 1,
    borderColor: "#14F195",
  },
  liveDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: "#14F195" },
  liveText: { color: "#14F195", fontSize: 11, fontWeight: "700", letterSpacing: 1 },
  tabRow: { flexDirection: "row", paddingHorizontal: 24, marginBottom: 16, gap: 8 },
  tab: {
    flex: 1, paddingVertical: 10, borderRadius: 10, alignItems: "center",
    backgroundColor: "#16161D", borderWidth: 1, borderColor: "#2A2A35",
  },
  tabActive: { backgroundColor: "#14F195", borderColor: "#14F195" },
  tabText: { color: "#6B7280", fontWeight: "600", fontSize: 14 },
  tabTextActive: { color: "#000000" },
  scroll: { flex: 1, paddingHorizontal: 24 },
  empty: { alignItems: "center", marginTop: 80, gap: 10 },
  emptyIcon: { fontSize: 48 },
  emptyTitle: { color: "#FFFFFF", fontSize: 18, fontWeight: "700" },
  emptySubtitle: { color: "#6B7280", fontSize: 14, textAlign: "center", paddingHorizontal: 20 },
  walletCard: {
    backgroundColor: "#16161D", borderRadius: 16, padding: 16,
    marginBottom: 12, borderWidth: 1, borderColor: "#2A2A35",
  },
  walletTop: { flexDirection: "row", alignItems: "center", gap: 12 },
  walletIconContainer: {
    width: 44, height: 44, borderRadius: 22,
    backgroundColor: "#9945FF", alignItems: "center", justifyContent: "center",
  },
  walletIcon: { color: "#FFFFFF", fontSize: 18, fontWeight: "700" },
  walletInfo: { flex: 1 },
  walletLabel: { color: "#FFFFFF", fontSize: 16, fontWeight: "600" },
  walletAddress: { color: "#6B7280", fontSize: 12, fontFamily: "monospace", marginTop: 2 },
  walletBalance: { alignItems: "flex-end" },
  balanceAmount: { color: "#FFFFFF", fontSize: 18, fontWeight: "700" },
  balanceSOL: { color: "#14F195", fontSize: 12, fontWeight: "600" },
  holdHint: { color: "#3A3A4A", fontSize: 11, marginTop: 10, textAlign: "right" },
  alertCard: {
    backgroundColor: "#16161D", borderRadius: 14, padding: 16, marginBottom: 10,
    borderWidth: 1, borderColor: "#2A2A35", flexDirection: "row",
    justifyContent: "space-between", alignItems: "center",
  },
  alertLeft: { flexDirection: "row", alignItems: "center", gap: 12, flex: 1 },
  alertDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: "#14F195" },
  alertLabel: { color: "#FFFFFF", fontSize: 14, fontWeight: "600" },
  alertMessage: { color: "#6B7280", fontSize: 12, marginTop: 2 },
  alertSig: { color: "#9945FF", fontSize: 11, fontFamily: "monospace", marginTop: 4 },
  alertTime: { color: "#6B7280", fontSize: 11 },
  clearBtn: {
    alignSelf: "flex-end", marginBottom: 12, paddingHorizontal: 14,
    paddingVertical: 6, borderRadius: 8, borderWidth: 1, borderColor: "#EF4444",
  },
  clearBtnText: { color: "#EF4444", fontSize: 13, fontWeight: "600" },
  fab: {
    position: "absolute", bottom: 32, left: 24, right: 24,
    backgroundColor: "#14F195", paddingVertical: 16, borderRadius: 16,
    alignItems: "center", shadowColor: "#14F195",
    shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.3,
    shadowRadius: 12, elevation: 8,
  },
  fabText: { color: "#000000", fontSize: 16, fontWeight: "700" },
  modalOverlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.7)", justifyContent: "flex-end" },
  modalCard: {
    backgroundColor: "#16161D", borderTopLeftRadius: 24, borderTopRightRadius: 24,
    padding: 24, borderWidth: 1, borderColor: "#2A2A35",
  },
  modalTitle: { color: "#FFFFFF", fontSize: 22, fontWeight: "700", marginBottom: 20 },
  modalLabel: {
    color: "#6B7280", fontSize: 13, marginBottom: 6,
    textTransform: "uppercase", letterSpacing: 0.5,
  },
  modalInput: {
    backgroundColor: "#0D0D12", color: "#FFFFFF", borderRadius: 12,
    paddingHorizontal: 16, paddingVertical: 14, fontSize: 14,
    borderWidth: 1, borderColor: "#2A2A35", marginBottom: 16,
  },
  modalBtn: {
    backgroundColor: "#14F195", paddingVertical: 16,
    borderRadius: 14, alignItems: "center", marginTop: 4,
  },
  modalBtnText: { color: "#000000", fontSize: 16, fontWeight: "700" },
  modalCancelBtn: { paddingVertical: 14, alignItems: "center", marginTop: 8 },
  modalCancelText: { color: "#6B7280", fontSize: 15 },
});