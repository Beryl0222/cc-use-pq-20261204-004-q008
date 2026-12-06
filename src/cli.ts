
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { instant,integer,number,object,point,records,identifier,readDataset,readModel,requireThat } from './data/contract.js';
import { Observations } from './data/samples.js';
import { explain,extract,statistics,surface } from './operator/surface.js';
import { compareModels,validation } from './validation/cross.js';
import { changes,timeline } from './validation/front.js';
import { variogram } from './validation/pairs.js';
import { transect } from './validation/transect.js';
import { surveillance } from './validation/stations.js';
import { sensitivity,altitudeRange } from './operator/sensitivity.js';
import { compareSurfaces } from './operator/compare-surfaces.js';
import { contributors } from './operator/contributions.js';
import { coverage } from './operator/coverage.js';
import { calibrate } from './validation/calibration.js';
import { inventory,subset } from './data/selection.js';
import { atomic,bounded,Reports } from './storage/reports.js';
import { trackLineage } from './lineage/track.js';
import { LineageStore,parseOptionOverrides } from './lineage/store.js';
import { queryRegion } from './lineage/graph.js';
import { reassessRuns } from './lineage/reassess.js';
import { renderCompositeSvg } from './lineage/map.js';
import { renderCompositePng } from './lineage/png-map.js';
import { runDemo } from './lineage/demo.js';

const commands={
  surface:'--data DATA --profile MODEL --time UTC [--tile N --cache N --out FILE]',
  explain:'--data DATA --profile MODEL --time UTC --x KM --y KM --elevation M',
  validate:'--data DATA --profile MODEL --time UTC [--mode station|zone --z N]',
  compare:'--data DATA --profiles MODELS --time UTC [--mode station|zone --share N]',
  changes:'--data DATA --profile MODEL --from UTC --to UTC [--threshold N --z N --minimum N --diagonal 0|1]',
  timeline:'--data DATA --profile MODEL --times UTC,UTC [--threshold N]',
  variogram:'--data DATA --profile MODEL --time UTC --edges N,N [--direction N --tolerance N --estimated 0|1]',
  transect:'--data DATA --profile MODEL --time UTC --route FILE [--spacing KM --gradient N --z N]',
  surveillance:'--data DATA --profile MODEL --stations ID,ID [--gap HOURS --signal N]',
  sensitivity:'--data DATA --profile MODEL --time UTC --x KM --y KM --elevation M [--threshold N]',
  altitude:'--data DATA --profile MODEL --time UTC --x KM --y KM --elevation M --low N --high N --offsets N,N',
  'compare-surfaces':'--data DATA --profile MODEL --candidate MODEL --time UTC [--threshold N]',
  coverage:'--data DATA --profile MODEL --time UTC [--arc DEGREES]',
  calibrate:'--data DATA --profile MODEL --training UTC,UTC --verification UTC [--mode station|zone]',
  inventory:'--data DATA [--from UTC --until UTC --limit N]',
  subset:'--data DATA --selection JSON --out FILE',
  save:'--data DATA --profile MODEL --time UTC --archive DIR --id NAME',
  list:'--archive DIR',
  show:'--archive DIR --id NAME',
  crop:'--archive DIR --id NAME --x N --y N --columns N --rows N',
  stats:'--archive DIR --id NAME',
  contributors:'--archive DIR --id NAME',
  audit:'--archive DIR',
  recover:'--archive DIR',
  'lineage-track':'--data DATA --profile MODEL --store DIR --name NAME [--times UTC,UTC] [--cold N --z N --minimum N --diagonal 0|1] [--move N --floor N --max-degree N --gap-radius N --max-gap-frames N --force 0|1]',
  'lineage-list':'--store DIR',
  'lineage-show':'--store DIR --name NAME [--section summary|graph|ledger|all]',
  'lineage-query':'--store DIR --name NAME [--time UTC] [--region ID | --cell N | --x KM --y KM]',
  'lineage-map':'--store DIR --name NAME [--svg FILE --png FILE]',
  'lineage-reassess':'--store DIR --old NAME --new NAME',
  'lineage-demo':'[--out DIR]',
};

class Args {
  readonly command:string;
  private readonly values=new Map<string,string>();
  constructor(input:string[]) {
    this.command=input[0]??'--help';
    for(let i=1;i<input.length;i+=2) {
      const key=input[i];
      const value=input[i+1];
      requireThat(/^--[a-z][a-z-]*$/.test(key) && value && !value.startsWith('--') && !this.values.has(key),
        'options','参数无值或重复 '+key);
      this.values.set(key,value);
    }
  }

  take(key:string,fallback?:string):string {
    const value=this.values.get(key)??fallback;
    requireThat(value!==undefined,key,'需要指定该参数');
    this.values.delete(key);
    return value;
  }

  num(key:string,fallback?:number):number {
    const value=this.take(key,fallback===undefined?undefined:String(fallback));
    requireThat(/^-?\d+(?:\.\d+)?$/.test(value),key,'需要十进制数字');
    return number(Number(value),-1e10,1e10,key);
  }

  whole(key:string,fallback?:number):number {
    return integer(this.num(key,fallback),0,Number.MAX_SAFE_INTEGER,key);
  }

  flag(key:string):boolean {
    return integer(this.num(key,0),0,1,key)===1;
  }

  end():void {
    requireThat(!this.values.size,'options','未知选项 '+[...this.values.keys()].join('、'));
  }
}

function json(path:string):unknown {
  return JSON.parse(bounded(path));
}

function inputs(args:Args) {
  return new Observations(readDataset(json(args.take('--data'))));
}

function model(args:Args) {
  return readModel(json(args.take('--profile')));
}

function single(args:Args) {
  return {observations:inputs(args),profile:model(args),time:instant(args.take('--time'),'time')};
}

function mode(args:Args) {
  const text=args.take('--mode','station');
  requireThat(text==='zone' || text==='station','mode','使用 station 或 zone');
  return text;
}

function archive(args:Args) {
  return new Reports(args.take('--archive'));
}

function target(args:Args) {
  return point({x:args.num('--x'),y:args.num('--y'),elevation:args.num('--elevation')});
}

function compareOptions(args:Args) {
  return {threshold:args.num('--threshold',8),z:args.num('--z',1.96),
    minimum:args.whole('--minimum',1),diagonal:args.flag('--diagonal')};
}

function optionalNumber(args:Args,key:string):number|undefined {
  const raw=args.take(key,'');
  if(raw==='') return undefined;
  requireThat(/^-?\d+(?:\.\d+)?$/.test(raw),key,'需要十进制数字');
  return Number(raw);
}

export function run(words:string[]):unknown {
  const args=new Args(words);
  switch(args.command) {
    case '--help':
    case 'help':
      args.end();
      return {usage:'cold-front-grid <command> [--option value]',commands:Object.keys(commands),arguments:commands};
    case 'surface': {
      const {observations,profile,time}=single(args);
      const opts={tile:args.whole('--tile',24),cache:args.whole('--cache',128)};
      const output=args.take('--out','');
      args.end();
      const report=surface(observations,profile,time,opts);
      if(output) {
        atomic(output,JSON.stringify(report)+'\n');
        return {output,summary:statistics(report),stats:report.stats};
      }
      return report;
    }
    case 'explain': {
      const {observations,profile,time}=single(args);
      const position=target(args);
      args.end();
      return explain(observations,profile,time,position);
    }
    case 'validate': {
      const {observations,profile,time}=single(args);
      const selected=mode(args);
      const z=args.num('--z',1.96);
      args.end();
      return validation(observations,profile,time,selected,z);
    }
    case 'compare': {
      const observations=inputs(args);
      const time=instant(args.take('--time'),'time');
      const options=object(json(args.take('--profiles')),'profiles');
      requireThat(Array.isArray(options.models),'models','需要配置列表');
      const profiles=options.models.map(readModel);
      const selected=mode(args);
      const minShare=args.num('--share',.75);
      const requireZones=args.whole('--zones',1);
      args.end();
      return compareModels(observations,profiles,time,selected,{minShare,requireZones});
    }
    case 'changes': {
      const obs=inputs(args);
      const profile=model(args);
      const from=instant(args.take('--from'),'from');
      const to=instant(args.take('--to'),'to');
      const options=compareOptions(args);
      args.end();
      return changes(surface(obs,profile,from),surface(obs,profile,to),options);
    }
    case 'timeline': {
      const obs=inputs(args);
      const profile=model(args);
      const times=args.take('--times').split(',').map(value=>instant(value,'time'));
      const options=compareOptions(args);
      args.end();
      return timeline(obs,profile,times,options);
    }
    case 'variogram': {
      const {observations,profile,time}=single(args);
      const edges=args.take('--edges').split(',').map(text=>{
        requireThat(/^\d+(?:\.\d+)?$/.test(text),'edges','需要十进制距离');
        return Number(text);
      });
      const orientation=args.take('--direction','');
      const tolerance=args.num('--tolerance',25);
      const includeEstimated=args.flag('--estimated');
      args.end();
      return variogram(observations,profile,time,{maxDistance:edges.at(-1)!,edges,
        direction:orientation===''?undefined:Number(orientation),tolerance,includeEstimated});
    }
    case 'transect': {
      const {observations,profile,time}=single(args);
      const route=records(json(args.take('--route')),2,50,'route').map(point);
      const options={spacing:args.num('--spacing',5),minimumGradient:args.num('--gradient',.2),
        z:args.num('--z',1.96),minimumSegments:args.whole('--minimum',1)};
      args.end();
      return transect(observations,profile,time,route,options);
    }
    case 'surveillance': {
      const observations=inputs(args);
      const profile=model(args);
      const stations=args.take('--stations').split(',').map(item=>identifier(item,'station'));
      const options={maxGapHours:args.num('--gap',12),signal:args.num('--signal',2.5),minimum:args.whole('--minimum',2)};
      args.end();
      return surveillance(observations,profile,stations,options);
    }
    case 'sensitivity': {
      const {observations,profile,time}=single(args);
      const position=target(args);
      const tolerance=args.num('--threshold',1);
      args.end();
      return sensitivity(observations,profile,time,position,tolerance);
    }
    case 'altitude': {
      const {observations,profile,time}=single(args);
      const position=target(args);
      const minLapse=args.num('--low');
      const maxLapse=args.num('--high');
      const offsets=args.take('--offsets').split(',').map(text=>{
        requireThat(/^-?\d+(?:\.\d+)?$/.test(text),'offsets','请输入高度差');
        return Number(text);
      });
      args.end();
      return altitudeRange(observations,profile,time,position,{minLapse,maxLapse,offsets});
    }
    case 'compare-surfaces': {
      const {observations,profile,time}=single(args);
      const candidate=readModel(json(args.take('--candidate')));
      const threshold=args.num('--threshold',1);
      args.end();
      return compareSurfaces(surface(observations,profile,time),surface(observations,candidate,time),threshold);
    }
    case 'coverage': {
      const {observations,profile,time}=single(args);
      const maxArc=args.num('--arc',190);
      args.end();
      return coverage(observations,profile,time,{maxArc});
    }
    case 'calibrate': {
      const observations=inputs(args);
      const profile=model(args);
      const training=args.take('--training').split(',').map(value=>instant(value,'time'));
      const verification=args.take('--verification').split(',').map(value=>instant(value,'time'));
      const selected=mode(args);
      const coverage=args.num('--coverage',.9);
      const minimum=args.whole('--minimum',4);
      const minScale=args.num('--minscale',.5);
      const maxScale=args.num('--maxscale',8);
      args.end();
      return calibrate(observations,profile,{training,verification,mode:selected,coverage,minimum,minScale,maxScale});
    }
    case 'inventory': {
      const observations=inputs(args);
      const from=args.take('--from',observations.times[0]);
      const until=args.take('--until',observations.times.at(-1)!);
      const limit=args.whole('--limit',50);
      args.end();
      return inventory(observations,{from,until,limit});
    }
    case 'subset': {
      const observations=inputs(args);
      const selection=object(json(args.take('--selection')),'selection');
      const destination=args.take('--out');
      args.end();
      const projected=subset(observations,{name:identifier(selection.name,'name'),
        zones:selection.zones,times:selection.times});
      atomic(destination,JSON.stringify(projected.dataset)+'\n');
      return {destination,data:projected.signature,summary:inventory(projected)};
    }
    case 'save': {
      const {observations,profile,time}=single(args);
      const storage=archive(args);
      const id=args.take('--id');
      args.end();
      return storage.save(id,surface(observations,profile,time));
    }
    case 'show':
    case 'stats':
    case 'contributors':
    case 'crop': {
      const storage=archive(args);
      const id=args.take('--id');
      const window=args.command==='crop'?{x:args.whole('--x'),y:args.whole('--y'),
        columns:args.whole('--columns'),rows:args.whole('--rows')}:null;
      args.end();
      const report=storage.get(id);
      if(window) {
        return extract(report,window);
      }
      if(args.command==='contributors') {
        return contributors(report);
      }
      return args.command==='show'?report:statistics(report);
    }
    case 'list':
    case 'audit':
    case 'recover': {
      const storage=archive(args);
      args.end();
      if(args.command==='list') {
        return storage.list();
      }
      return args.command==='recover'?{recovered:storage.recover()}:storage.audit();
    }
    case 'lineage-track': {
      const dataPath=args.take('--data');
      const profilePath=args.take('--profile');
      const store=new LineageStore(args.take('--store'));
      const name=identifier(args.take('--name'),'运行名称');
      const timesText=args.take('--times','');
      const times=timesText?timesText.split(',').map(value=>instant(value,'time')):undefined;
      const options=parseOptionOverrides({
        cold:optionalNumber(args,'--cold'),
        z:optionalNumber(args,'--z'),
        minimum:optionalNumber(args,'--minimum'),
        diagonal:args.flag('--diagonal') || undefined,
        move:optionalNumber(args,'--move'),
        floor:optionalNumber(args,'--floor'),
        maxDegree:optionalNumber(args,'--max-degree'),
        gapRadius:optionalNumber(args,'--gap-radius'),
        maxGapFrames:optionalNumber(args,'--max-gap-frames'),
      });
      const force=args.flag('--force');
      args.end();
      const dataset=readDataset(json(dataPath));
      const profile=readModel(json(profilePath));
      const report=trackLineage({dataset,profile,options,times}).report;
      const manifest=store.saveRun({name,report,dataset,profile,force});
      store.writeArtifact(name,'composite.svg',renderCompositeSvg(report));
      store.writeArtifact(name,'composite.png',renderCompositePng(report));
      return {manifest,summary:report.summary,times:report.times,
        artifacts:['composite.svg','composite.png']};
    }
    case 'lineage-list': {
      const store=new LineageStore(args.take('--store'));
      args.end();
      return store.list();
    }
    case 'lineage-show': {
      const store=new LineageStore(args.take('--store'));
      const name=identifier(args.take('--name'),'运行名称');
      const section=args.take('--section','summary');
      args.end();
      const report=store.loadReport(name);
      if(section==='all') return report;
      if(section==='graph') {
        return {graph:report.graph,components:report.components,events:report.events,
          boundaries:[...report.boundaries,...report.gapBoundaries].map(b=>({
            step:b.step,fromTime:b.fromTime,toTime:b.toTime,adjacent:b.adjacent,
            ambiguous:b.ambiguous,optimalCount:b.optimalCount,optimalScore:b.optimalScore,
            selectedLinkIds:b.selectedLinkIds,events:b.events,
            links:b.links.map(l=>({id:l.id,from:l.from,to:l.to,score:Number(l.score.toFixed(4)),
              grade:l.grade,selected:l.selected,feasible:l.feasible,acrossGap:l.acrossGap,
              overlapCells:l.overlapCells,boundaryContacts:l.boundaryContacts,
              centroidDistanceKm:Number(l.centroidDistanceKm.toFixed(2)),
              cellSupportedStations:l.cellSupportedStations,missingStations:l.missingStations,
              reasons:l.reasons,gaps:l.gaps}))}))};
      }
      if(section==='ledger') return {ledger:report.ledger};
      return {
        name,createdAt:report.createdAt,datasetId:report.datasetId,dataHash:report.dataHash,
        profileId:report.profileId,options:report.options,times:report.times,summary:report.summary,
        frames:report.frames.map(f=>({time:f.time,missingStations:f.missingStations,
          regions:f.regions.map(r=>({id:r.id,cells:r.cells,confirmedCells:r.confirmedCells,
            possibleCells:r.possibleCells,support:r.support,centroid:r.centroid,
            meanTemperature:Number(r.meanTemperature.toFixed(2)),stations:r.stations,
            missingWithin:r.missingWithin}))})),
        events:report.events,components:report.components,
        mergeAudits:report.ledger.mergeAudits,birthAudits:report.ledger.birthAudits,
      };
    }
    case 'lineage-query': {
      const store=new LineageStore(args.take('--store'));
      const name=identifier(args.take('--name'),'运行名称');
      const timeText=args.take('--time','');
      const time=timeText?instant(timeText,'time'):undefined;
      const regionId=args.take('--region','');
      const cellText=args.take('--cell','');
      const xText=args.take('--x','');
      const yText=args.take('--y','');
      args.end();
      const report=store.loadReport(name);
      let selector;
      if(regionId) selector={kind:'id' as const,id:identifier(regionId,'区域编号')};
      else if(cellText!=='') selector={kind:'cell' as const,index:integer(Number(cellText),0,1000000,'cell')};
      else if(xText!=='' && yText!=='') selector={kind:'coordinate' as const,x:number(Number(xText),-10000,10000,'x'),y:number(Number(yText),-10000,10000,'y')};
      else requireThat(false,'lineage-query','需要 --region ID，或 --cell 偏移，或 --x/--y 坐标');
      return queryRegion(report,time,selector);
    }
    case 'lineage-map': {
      const store=new LineageStore(args.take('--store'));
      const name=identifier(args.take('--name'),'运行名称');
      const svgPath=args.take('--svg','');
      const pngPath=args.take('--png','');
      args.end();
      const report=store.loadReport(name);
      const svg=renderCompositeSvg(report);
      const png=renderCompositePng(report);
      const written:string[]=[];
      if(svgPath) { atomic(svgPath,svg); written.push(svgPath); }
      else written.push(store.writeArtifact(name,'composite.svg',svg));
      if(pngPath) { mkdirSync(dirname(resolve(pngPath)),{recursive:true}); writeFileSync(pngPath,png); written.push(pngPath); }
      else written.push(store.writeArtifact(name,'composite.png',png));
      return {name,written,svgBytes:Buffer.byteLength(svg),pngBytes:png.length};
    }
    case 'lineage-reassess': {
      const store=new LineageStore(args.take('--store'));
      const oldName=identifier(args.take('--old'),'旧版本');
      const newName=identifier(args.take('--new'),'新版本');
      args.end();
      return reassessRuns(store.loadReport(oldName),store.loadReport(newName),oldName,newName);
    }
    case 'lineage-demo': {
      const out=args.take('--out','examples/valley-lineage');
      args.end();
      return runDemo(out);
    }
    default:
      requireThat(false,'command','未知操作 '+args.command);
  }
}

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {
    console.log(JSON.stringify(run(process.argv.slice(2)),null,2));
  } catch(error) {
    console.error(error instanceof Error?error.message:String(error));
    process.exitCode=2;
  }
}
