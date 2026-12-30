import type { RegionData } from '../../engine/types';
import { Button } from '../components/Button';
import { Modal } from '../components/Modal';
import { STR } from '../strings.id';

export interface CreditsModalProps {
  readonly version: string;
  readonly region: RegionData | null;
  readonly regionError: string | null;
  readonly onClose: () => void;
}

const LICENSE_LINKS: ReadonlyArray<{ readonly label: string; readonly href: string }> = [
  { label: STR.creditsLinkOsm, href: 'https://opendatacommons.org/licenses/odbl/1-0/' },
  { label: STR.creditsLinkGhs, href: 'https://creativecommons.org/licenses/by/4.0/' },
  {
    label: STR.creditsLinkCopernicus,
    href: 'https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM',
  },
  { label: STR.creditsLinkSrtm, href: 'https://www.earthdata.nasa.gov/data/instruments/srtm' },
];

export function CreditsModal({ version, region, regionError, onClose }: CreditsModalProps): React.JSX.Element {
  const sources = region?.sources.sources ?? [];
  const dataStatus = region?.meta.dataStatus ?? null;
  const isPlaceholder = dataStatus === 'placeholder-until-build';

  return (
    <Modal title={STR.creditsTitle} size="lg" onClose={onClose} testId="credits-modal">
      <section className="nt-section">
        <h3 className="nt-section__title">{STR.appTitle}</h3>
        <p className="nt-text">{STR.appSubtitle} — {STR.phaseLabel}</p>
        <p className="nt-text">
          {STR.creditsVersion}: <strong>{version}</strong>
        </p>
        <p className="nt-text">
          {STR.creditsDataStatus}:{' '}
          {dataStatus === null ? (
            <span className="nt-badge nt-badge--muted">-</span>
          ) : isPlaceholder ? (
            <span className="nt-badge nt-badge--warning">{STR.creditsDataStatusPlaceholder}</span>
          ) : (
            <span className="nt-badge">{STR.creditsDataStatusReal}</span>
          )}
        </p>
        {region ? (
          <p className="nt-text nt-text--muted">
            Dataset: {region.metadata.nama} ({region.metadata.id}) · versi {region.meta.dataVersion} · {region.zones.length} zona · {region.terrain.length} sampel medan
          </p>
        ) : (
          <p className="nt-text nt-text--muted">{regionError ?? STR.loadingRegion}</p>
        )}
        {isPlaceholder ? <p className="nt-notice nt-notice--warning">{STR.creditsPlaceholderNote}</p> : null}
        <p className="nt-text nt-text--muted">
          Peta makro Indonesia (garis pantai &amp; batas wilayah): Natural Earth 50m (Public Domain).
        </p>
      </section>

      <section className="nt-section">
        <h3 className="nt-section__title">{STR.creditsSourcesTitle}</h3>
        <ul className="nt-source-list">
          {sources.map((source) => (
            <li key={source.id} className="nt-source">
              <div className="nt-source__head">
                <strong>{source.nama}</strong>
                <span className={`nt-badge${source.peran === 'aktif' ? '' : ' nt-badge--muted'}`}>
                  {source.peran === 'aktif' ? STR.creditsActive : STR.creditsReference}
                </span>
              </div>
              <p className="nt-source__attribution">{source.teksAtribusi}</p>
              <dl className="nt-source__meta">
                <div>
                  <dt>{STR.creditsLicense}</dt>
                  <dd>{source.lisensi}</dd>
                </div>
                <div>
                  <dt>Versi</dt>
                  <dd>{source.versi}</dd>
                </div>
                <div>
                  <dt>URL</dt>
                  <dd>{source.url}</dd>
                </div>
                <div>
                  <dt>{STR.creditsScope}</dt>
                  <dd>{source.cakupan}</dd>
                </div>
                <div>
                  <dt>Format asli</dt>
                  <dd>{source.formatAsli}</dd>
                </div>
                <div>
                  <dt>{STR.creditsChanges}</dt>
                  <dd>{source.perubahan}</dd>
                </div>
                <div>
                  <dt>{STR.creditsDownloaded}</dt>
                  <dd>{source.tanggalUnduh}</dd>
                </div>
                {source.catatan ? (
                  <div>
                    <dt>Catatan</dt>
                    <dd>{source.catatan}</dd>
                  </div>
                ) : null}
              </dl>
            </li>
          ))}
        </ul>
      </section>

      <section className="nt-section">
        <h3 className="nt-section__title">{STR.creditsLinksTitle}</h3>
        <ul className="nt-link-list">
          {LICENSE_LINKS.map((link) => (
            <li key={link.href}>
              <a href={link.href} target="_blank" rel="noreferrer noopener">
                {link.label}
              </a>
            </li>
          ))}
        </ul>
      </section>

      <footer className="nt-card__footer">
        <Button variant="primary" onClick={onClose}>
          {STR.creditsClose}
        </Button>
      </footer>
    </Modal>
  );
}
