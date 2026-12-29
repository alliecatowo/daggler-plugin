import { Button } from "@openai/apps-sdk-ui/components/Button";
import {
  Branch,
  ChevronDown,
  File as FileIcon,
  X,
} from "@openai/apps-sdk-ui/components/Icon";
import { useEffect, useId, useRef, useState } from "react";
import {
  defaultFixture,
  fixtureRefs,
  fixturePaths,
  fixtureRepositories,
  type WorkspaceFixture,
} from "./workspace-fixtures";
import { BranchPicker, type RefKind } from "./branch-picker";
import "./workspace-fixture-selectors.css";

type SelectFixture = (fixture: WorkspaceFixture) => void;

export function FixtureFilePicker({
  name,
  fixture,
  select,
  openLocal,
}: {
  name: string;
  fixture: WorkspaceFixture;
  select: SelectFixture;
  openLocal?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  return (
    <div
      className="fixture-file-picker"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <h1>
        <button
          ref={trigger}
          type="button"
          title="Choose workflow file"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          <FileIcon className="fixture-file-icon" aria-hidden="true" />
          <span>{name}</span>
          <ChevronDown aria-hidden="true" />
        </button>
      </h1>
      {open && (
        <div
          id={id}
          className="fixture-file-menu"
          role="group"
          aria-label="Workflow files"
        >
          {fixturePaths.map((path) => (
            <button
              key={path}
              type="button"
              aria-pressed={fixture.path === path}
              onClick={() => {
                setOpen(false);
                select({ ...fixture, path });
                trigger.current?.focus();
              }}
            >
              {path}
            </button>
          ))}
          {openLocal && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                openLocal();
              }}
            >
              Open local file…
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function FixtureBranchPicker({
  fixture,
  local,
  select,
}: {
  fixture: WorkspaceFixture;
  local?: boolean;
  select: SelectFixture;
}) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<RefKind>("branches");
  return (
    <BranchPicker
      label={local ? "Local draft" : fixture.ref.name}
      selected={
        !local && fixture.ref.kind === kind ? fixture.ref.name : undefined
      }
      open={open}
      setOpen={(next) => {
        if (next) setKind(local ? "branches" : fixture.ref.kind);
        setOpen(next);
      }}
      kind={kind}
      setKind={setKind}
      options={fixtureRefs[kind].map((name) => ({
        value: name,
        name,
        default: kind === "branches" && name === "main",
      }))}
      select={(value) => {
        const branch = fixtureRefs.branches.find((name) => name === value);
        const tag = fixtureRefs.tags.find((name) => name === value);
        if (kind === "branches" && branch)
          select({ ...fixture, ref: { kind, name: branch } });
        if (kind === "tags" && tag)
          select({ ...fixture, ref: { kind, name: tag } });
      }}
    />
  );
}

export function FixtureRepositoryPicker({ select }: { select: SelectFixture }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const title = useId();
  const [open, setOpen] = useState(false);
  const [account, setAccount] = useState("all");
  const [search, setSearch] = useState("");
  const accounts = [
    ...new Set(fixtureRepositories.map((repo) => repo.account)),
  ];
  const repositories = fixtureRepositories.filter(
    (repo) =>
      (account === "all" || repo.account === account) &&
      `${repo.account}/${repo.name}`
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  useEffect(() => {
    const node = dialog.current;
    if (open && node && !node.open) node.showModal();
  }, [open]);
  return (
    <>
      <Button
        ref={trigger}
        color="secondary"
        variant="outline"
        size="sm"
        onClick={() => {
          setAccount("all");
          setSearch("");
          setOpen(true);
        }}
      >
        <Branch aria-hidden="true" /> Repos
      </Button>
      <dialog
        ref={dialog}
        className="fixture-repo-dialog"
        aria-labelledby={title}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return;
          const { left, right, top, bottom } =
            event.currentTarget.getBoundingClientRect();
          if (
            event.clientX < left ||
            event.clientX > right ||
            event.clientY < top ||
            event.clientY > bottom
          )
            event.currentTarget.close();
        }}
        onClose={() => {
          setOpen(false);
          trigger.current?.focus();
        }}
      >
        <div className="fixture-repo-heading">
          <div>
            <h2 id={title}>Choose a repository</h2>
            <p>Browse example repositories and open a workflow.</p>
          </div>
          <Button
            color="secondary"
            variant="ghost"
            size="sm"
            uniform
            aria-label="Close repository selection"
            onClick={() => dialog.current?.close()}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
        <div className="fixture-repo-filters">
          <label>
            Account
            <select
              value={account}
              onChange={(event) => setAccount(event.currentTarget.value)}
            >
              <option value="all">All accounts</option>
              {accounts.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          <label>
            Repository name
            <input
              type="search"
              autoFocus
              value={search}
              onChange={(event) => setSearch(event.currentTarget.value)}
              placeholder="Search repositories"
            />
          </label>
        </div>
        <ul className="fixture-repo-list" aria-label="Example repositories">
          {repositories.map((repo) => (
            <li key={repo.name}>
              <div>
                <span>{repo.account}/</span>
                <strong>{repo.name}</strong>
                <small>{repo.private ? "Private" : "Public"}</small>
              </div>
              <Button
                size="sm"
                color="primary"
                aria-label={`Open ${repo.name}`}
                onClick={() => {
                  dialog.current?.close();
                  select({ ...defaultFixture, repository: repo.name });
                }}
              >
                Open
              </Button>
            </li>
          ))}
        </ul>
        {repositories.length === 0 && (
          <div className="fixture-repo-empty" role="status">
            No repositories match your search.
          </div>
        )}
      </dialog>
    </>
  );
}
