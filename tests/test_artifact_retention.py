"""Contracts for artifact lifetime and the consumers that depend on uploads."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / '.github' / 'workflows'


def workflow(name):
    return (WORKFLOWS / name).read_text()


def step(text, marker):
    start = text.index(marker)
    end = text.find('\n      - ', start + len(marker))
    return text[start:end if end != -1 else None]


class ArtifactRetentionTests(unittest.TestCase):
    def test_desktop_release_and_preview_lifetimes_and_download(self):
        text = workflow('desktop.yml')
        self.assertIn('DESKTOP_PREVIEW_DAYS: ${{ vars.DESKTOP_PREVIEW_DAYS || 14 }}', text)
        self.assertIn('DESKTOP_RELEASE_FILES_DAYS: ${{ vars.DESKTOP_RELEASE_FILES_DAYS || 90 }}', text)
        upload = step(text, '- name: Upload complete preview files')
        self.assertIn('id: preview', upload)
        self.assertIn('retention-days: ${{ inputs.publish && env.DESKTOP_RELEASE_FILES_DAYS || env.DESKTOP_PREVIEW_DAYS }}', upload)
        self.assertIn('artifact-id: ${{ steps.preview.outputs.artifact-id }}', text)
        download = step(text, '- name: Download only the verified build artifact')
        self.assertIn('artifact-ids: ${{ needs.preview.outputs.artifact-id }}', download)
        self.assertIn('digest-mismatch: error', download)
        self.assertIn('needs: preview', text)
        self.assertIn('retention-days: ${{ vars.DESKTOP_DIAGNOSTICS_DAYS || 14 }}', step(text, '- name: Retain build diagnostics'))

    def test_pages_upload_remains_connected_to_deploy(self):
        text = workflow('pages.yml')
        upload = step(text, '- uses: actions/upload-pages-artifact@')
        self.assertIn('path: site', upload)
        self.assertIn('retention-days: ${{ vars.PAGES_ARTIFACT_DAYS || 3 }}', upload)
        self.assertGreater(text.index('- uses: actions/deploy-pages@'), text.index('- uses: actions/upload-pages-artifact@'))
        self.assertIn('id: deployment', step(text, '- uses: actions/deploy-pages@'))

    def test_evidence_uploads_have_independent_retention(self):
        cases = [
            ('ci.yml', 'browser-results', 'BROWSER_RESULTS_DAYS'),
            ('ci.yml', 'native-cache-${{ matrix.backend }}', 'NATIVE_CACHE_RECEIPTS_DAYS'),
            ('ci.yml', 'native-lora-${{ matrix.backend }}', 'NATIVE_LORA_RESULTS_DAYS'),
            ('apple-silicon-validation.yml', None, 'APPLE_SILICON_EVIDENCE_DAYS'),
            ('homelab-linux-validation.yml', None, 'HOMELAB_LINUX_EVIDENCE_DAYS'),
            ('metal-lora-inference.yml', None, 'METAL_LORA_EVIDENCE_DAYS'),
        ]
        for filename, artifact, variable in cases:
            with self.subTest(variable=variable):
                text = workflow(filename)
                marker = 'name: ' + artifact if artifact else 'uses: actions/upload-artifact@'
                self.assertIn('retention-days: ${{ vars.' + variable + ' || 14 }}', step(text, marker))


if __name__ == '__main__':
    unittest.main()
