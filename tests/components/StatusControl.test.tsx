import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StatusControl } from "@/components/StatusControl";
import { STATUS_LABEL, STATUSES } from "@/lib/issues/constants";

const options = STATUSES.map((status) => ({ value: status, label: STATUS_LABEL[status] }));
const action = async () => {};

describe("StatusControl", () => {
  it("kent alle statussen, ook Wacht en Gemerged", () => {
    const markup = renderToStaticMarkup(
      <StatusControl action={action} number={5} value="todo" waitingOn={null} followUpOn={null} options={options} />,
    );
    for (const label of ["Backlog", "Todo", "In Progress", "Wacht", "Gemerged", "Done", "Canceled"]) expect(markup).toContain(`>${label}</option>`);
  });

  it("toont de wachtvelden niet zolang de status iets anders is (met JavaScript), en zonder JavaScript in noscript", () => {
    const markup = renderToStaticMarkup(
      <StatusControl action={action} number={5} value="in_progress" waitingOn={null} followUpOn={null} options={options} />,
    );
    const outsideNoscript = markup.replace(/<noscript>[\s\S]*<\/noscript>/, "");
    expect(outsideNoscript).not.toContain('name="waiting_on"');
    expect(outsideNoscript).not.toContain("Wacht opslaan");
    // Zonder JavaScript moet Wacht wel te kiezen zijn: de velden staan dan in noscript.
    expect(markup).toMatch(/<noscript>[\s\S]*name="waiting_on"[\s\S]*name="follow_up_on"[\s\S]*<\/noscript>/);
  });

  it("toont bij een wachtend issue de ingevulde, verplichte velden en een opslaanknop", () => {
    const markup = renderToStaticMarkup(
      <StatusControl action={action} number={5} value="waiting" waitingOn="Supabase support" followUpOn="2026-10-20" options={options} />,
    );
    expect(markup).toContain('value="Supabase support"');
    expect(markup).toContain('value="2026-10-20"');
    expect(markup).toMatch(/name="waiting_on"/);
    expect(markup).toContain("required");
    expect(markup).toContain('maxLength="200"');
    expect(markup).toContain("Wacht opslaan");
    expect(markup).toContain('<option value="waiting" selected="">Wacht</option>');
  });
});
