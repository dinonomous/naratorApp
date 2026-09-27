const fs = require('fs');
const path = require('path');

const fileMap = {
  "chunk.ts": "stages/chunk.ts",
  "scrape.ts": "stages/scrape.ts",
  "vision.ts": "stages/vision.ts",
  "narration.ts": "stages/narration.ts",
  "tts.ts": "stages/tts.ts",
  "video.ts": "stages/video.ts",
  "thumbnail.ts": "stages/thumbnail.ts",
  
  "run.ts": "core/run.ts",
  "jobRunner.ts": "core/jobRunner.ts",
  "types.ts": "core/types.ts",
  "chapterMaintenance.ts": "core/chapterMaintenance.ts",
  "storyMemory.ts": "core/storyMemory.ts",
  "narrationRefresh.ts": "core/narrationRefresh.ts",
  
  "chunkGeometry.ts": "utils/chunkGeometry.ts",
  "kenBurnsGeometry.ts": "utils/kenBurnsGeometry.ts",
  "kenBurnsRender.ts": "utils/kenBurnsRender.ts",
  "videoRender.ts": "utils/videoRender.ts",
  "thumbnailOverlay.ts": "utils/thumbnailOverlay.ts",
  "ffmpeg.ts": "utils/ffmpeg.ts",
  "ttsSynth.ts": "utils/ttsSynth.ts",
  "wav.ts": "utils/wav.ts",
  "pollinationsClient.ts": "utils/pollinationsClient.ts"
};

const pipelineDir = path.join(__dirname, 'main/pipeline');

// Ensure dirs exist
const dirs = new Set(Object.values(fileMap).map(p => path.dirname(p)));
for (const dir of dirs) {
  const full = path.join(pipelineDir, dir);
  if (!fs.existsSync(full)) {
    fs.mkdirSync(full, { recursive: true });
  }
}

// Helper to process all TS files in a directory recursively
function getFiles(dir, filesList = []) {
  const files = fs.readdirSync(dir);
  for (const file of files) {
    const full = path.join(dir, file);
    if (fs.statSync(full).isDirectory()) {
      getFiles(full, filesList);
    } else if (full.endsWith('.ts')) {
      filesList.push(full);
    }
  }
  return filesList;
}

// Step 1: Update imports BEFORE moving, while we know where things are going.
// Wait, it's easier to move first in memory, compute what the imports should be.
const allTsFiles = getFiles(path.join(__dirname, 'main'));

for (const file of allTsFiles) {
  let content = fs.readFileSync(file, 'utf8');
  let changed = false;

  const isInsidePipeline = file.startsWith(pipelineDir);
  const oldPipelineRelative = isInsidePipeline ? path.basename(file) : null;
  const newPipelineRelative = oldPipelineRelative ? fileMap[oldPipelineRelative] : null;
  const oldDir = isInsidePipeline ? pipelineDir : path.dirname(file);
  const newDir = newPipelineRelative ? path.join(pipelineDir, path.dirname(newPipelineRelative)) : path.dirname(file);

  // We find all import/export statements
  const importRegex = /(import|export)\s+([^'"]*)\s+from\s+['"]([^'"]+)['"]/g;
  content = content.replace(importRegex, (match, type, clause, importPath) => {
    // Check if the import path needs updating
    
    let resolvedImport;
    if (importPath.startsWith('.')) {
      resolvedImport = path.resolve(path.dirname(file), importPath);
    } else {
      return match; // not a local import
    }

    // Now, is the resolved file something that is moving?
    let importMovingTo = null;
    if (resolvedImport.startsWith(pipelineDir)) {
      // The thing being imported is in pipeline.
      const importedBasename = path.basename(resolvedImport); // e.g. 'chunk', 'video' or 'chunk.ts'
      // Try to find it in fileMap (adding .ts if needed)
      const exactKey = Object.keys(fileMap).find(k => k === importedBasename || k === importedBasename + '.ts');
      if (exactKey) {
        importMovingTo = path.join(pipelineDir, fileMap[exactKey].replace('.ts', ''));
      } else {
        importMovingTo = resolvedImport; // Not moving, stays in pipeline (e.g. index.ts?)
      }
    } else {
      importMovingTo = resolvedImport;
    }

    // Now we know where the imported file will be (importMovingTo)
    // We also know where THIS file will be (newDir)
    
    // Calculate new relative path
    let newRelative = path.relative(newDir, importMovingTo);
    if (!newRelative.startsWith('.')) {
      newRelative = './' + newRelative;
    }
    
    // Replace windows separators if any
    newRelative = newRelative.replace(/\\/g, '/');
    
    if (newRelative !== importPath) {
      changed = true;
      return `${type} ${clause} from '${newRelative}'`;
    }
    return match;
  });

  if (changed) {
    fs.writeFileSync(file, content);
  }
}

// Step 2: Now physically move the files
for (const [oldName, newRelativePath] of Object.entries(fileMap)) {
  const oldPath = path.join(pipelineDir, oldName);
  const newPath = path.join(pipelineDir, newRelativePath);
  if (fs.existsSync(oldPath)) {
    fs.renameSync(oldPath, newPath);
    console.log(`Moved ${oldName} to ${newRelativePath}`);
  }
}

// Step 3: Run typecheck to verify
console.log('Done moving. Please run pnpm typecheck.');
