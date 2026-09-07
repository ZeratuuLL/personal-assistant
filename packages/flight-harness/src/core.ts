import fs from 'node:fs';
import path from 'node:path';
import { SearchCache, cachedSearch } from './cache.js';
import type { SearchOptions } from './filters.js';
import { profiles } from './profile.js';
import { adapterFor } from './providers/registry.js';
import { requireSource, sourceCatalog, type SourceName } from './sources.js';
import { validateSearch } from './validation.js';
import type { FlightSearch } from './types.js';
export const listSources = () => Object.entries(sourceCatalog).map(([id,s])=>`${id} — ${s.name} · ${s.authentication} · ${s.coverage}`);
export const listProfiles = (source:SourceName) => profiles.list(requireSource(source)).map(profile=>profiles.binding(source,profile));
export const createProfile = (source:SourceName,profile:string) => profiles.create(requireSource(source),profile);
export const deleteProfile = (source:SourceName,profile:string,confirmed:boolean) => profiles.remove(requireSource(source),profile,confirmed);
export const checkAuthentication = (source:SourceName,profile:string) => {
  profiles.require(source,profile);
  return adapterFor(source).checkAuthentication(profile);
};
export const login = (source:SourceName,profile:string,ready:()=>Promise<void>) => {
  const dir=profiles.require(source,profile);
  // Clear old identity-dependent offers before manual reauthentication.
  fs.rmSync(path.join(dir,'.flight-cache'),{recursive:true,force:true});
  return adapterFor(source).login(profile,ready);
};
export const searchFlights = (query:FlightSearch,options:SearchOptions={}) => {
  validateSearch(query);
  const source=requireSource(query.provider);
  const dir=profiles.require(source,query.profile);
  return cachedSearch(query,options,new SearchCache(path.join(dir,'.flight-cache')),
    q=>adapterFor(source).search(q));
};
