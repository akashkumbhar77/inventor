import { useState } from "react";
import { PageHeading, Unavailable, useBranchNames, time, type ScreenProps } from "./shared.js";
import type { DemoMovementKind } from "../../src/demo/store.js";
import { useLanguage } from "../Language.js";

const kinds: Record<DemoMovementKind, string> = { sale: "Sale", receipt: "Received", return: "Return", "transfer-out": "Transfer out", "transfer-in": "Transfer in" };

export function ActivityView({ branch, records, ready }: Pick<ScreenProps, "branch" | "records" | "ready">) {
  const { t } = useLanguage();
  const branchNames = useBranchNames();
  const marathiKinds: Record<DemoMovementKind, string> = { sale: "विक्री", receipt: "प्राप्ती", return: "परतावा", "transfer-out": "शाखेतून हस्तांतरण", "transfer-in": "शाखेत हस्तांतरण" };
  const [scope, setScope] = useState<"branch" | "all">("branch");
  const movements = (records?.movements ?? []).filter(move => scope === "all" || move.branch === branch);
  // Salesperson stays on the sale record (it is not sent to the AI assistant); look it up for discounted sales.
  const salesperson = new Map((records?.sales ?? []).filter(sale => sale.salespersonName).map(sale => [sale.invoiceNo, sale.salespersonName]));
  return (
    <>
      <PageHeading title={t("Activity", "हालचाली")}>{t("Every stock change is recorded with its reason, reference and the balance after it.", "साठ्यातील प्रत्येक बदलाचे कारण, संदर्भ आणि बदलानंतरची शिल्लक येथे नोंदवली जाते.")}</PageHeading>
      {!ready ? <Unavailable /> : (
        <section className="panel">
          <div className="panel-toolbar">
            <div><h2>{t("Stock movements", "साठ्यातील हालचाली")}</h2><p>{t("Fictional demo history since the last reset – not an audit trail", "प्रात्यक्षिक पुन्हा सेट केल्यापासूनचा काल्पनिक इतिहास; ही लेखापरीक्षण नोंद नाही")}</p></div>
            <div className="segmented" role="group" aria-label={t("Activity scope", "हालचालींची व्याप्ती")}>
              <button aria-pressed={scope === "branch"} onClick={() => setScope("branch")}>{branchNames[branch]}</button>
              <button aria-pressed={scope === "all"} onClick={() => setScope("all")}>{t("Both branches", "दोन्ही शाखा")}</button>
            </div>
          </div>
          <div className="table-scroll">
            <table>
              <thead><tr><th>{t("Time", "वेळ")}</th><th>{t("Type", "प्रकार")}</th><th>{t("Reference", "संदर्भ")}</th><th>{t("Product", "उत्पादन")}</th><th>{t("Branch", "शाखा")}</th><th>{t("Change", "बदल")}</th><th>{t("Balance after", "बदलानंतरची शिल्लक")}</th></tr></thead>
              <tbody>{movements.map(move => (
                <tr key={move.id}>
                  <td>{time(move.at)}</td>
                  <td><span className={`tag ${move.change > 0 ? "good" : move.change < 0 ? "info" : "warn"}`}>{t(kinds[move.kind], marathiKinds[move.kind])}</span></td>
                  <td className="sku">{move.reference}</td>
                  <td>{move.name}{move.note && <small className="row-note">{move.note}{move.kind === "sale" && salesperson.has(move.reference) ? ` · ${t("by", "देणारे:")} ${salesperson.get(move.reference)}` : ""}</small>}</td>
                  <td>{branchNames[move.branch]}</td>
                  <td><strong>{move.change > 0 ? `+${move.change}` : move.change}</strong></td>
                  <td>{move.balanceAfter}</td>
                </tr>
              ))}</tbody>
            </table>
            {movements.length === 0 && <div className="empty">{t("No stock changes yet. Make a sale, receive stock or dispatch a transfer.", "साठ्यात अद्याप बदल नाही. विक्री करा, साठा स्वीकारा किंवा दुसऱ्या शाखेत पाठवा.")}</div>}
          </div>
        </section>
      )}
    </>
  );
}
