import { afterEach, describe, expect, it } from 'bun:test';
import {
	CHANNEL_CODE_ENTROPY_BITS,
	NUMBER_CHOICES,
	WORD_COUNT_PER_CODE,
	WORD_LIST,
	generateWordCode,
} from '../word-codes';

describe('generateWordCode', () => {
	const originalGetRandomValues = crypto.getRandomValues.bind(crypto);

	afterEach(() => {
		Object.defineProperty(crypto, 'getRandomValues', {
			value: originalGetRandomValues,
			configurable: true,
			writable: true,
		});
	});

	it('generates word-word-word-word-NN codes with four distinct words and a two-digit number', () => {
		const seen = new Set<string>();
		for (let i = 0; i < 64; i += 1) {
			const code = generateWordCode();
			expect(code).toMatch(/^[a-z]+-[a-z]+-[a-z]+-[a-z]+-[1-9][0-9]$/);
			const parts = code.split('-');
			expect(parts).toHaveLength(5);
			const words = parts.slice(0, 4);
			expect(new Set(words).size).toBe(4);
			const num = Number(parts[4]);
			expect(num).toBeGreaterThanOrEqual(10);
			expect(num).toBeLessThanOrEqual(99);
			seen.add(code);
		}
		expect(seen.size).toBeGreaterThan(50);
	});

	it('uses crypto.getRandomValues and avoids generating duplicate words in a single code', () => {
		const calls: number[] = [];
		const sequence = [0, 0, 1, 1, 2, 3, 5];
		let idx = 0;
		Object.defineProperty(crypto, 'getRandomValues', {
			value: <T extends ArrayBufferView>(arr: T): T => {
				calls.push(idx);
				const view = new Uint32Array(arr.buffer, arr.byteOffset, arr.byteLength / 4);
				view[0] = sequence[idx % sequence.length]!;
				idx += 1;
				return arr;
			},
			configurable: true,
			writable: true,
		});

		const code = generateWordCode();
		expect(calls.length).toBeGreaterThanOrEqual(5);
		const parts = code.split('-');
		const words = parts.slice(0, 4);
		expect(new Set(words).size).toBe(4);
	});

	it('pins wordlist size, uniqueness, word shape, and >= 48-bit entropy', () => {
		expect(new Set(WORD_LIST).size).toBe(WORD_LIST.length);
		for (const word of WORD_LIST) {
			expect(word).toMatch(/^[a-z]{2,12}$/);
		}
		expect(WORD_LIST.length).toBeGreaterThanOrEqual(1500);
		expect(WORD_COUNT_PER_CODE).toBe(4);
		expect(NUMBER_CHOICES).toBe(90);
		expect(CHANNEL_CODE_ENTROPY_BITS).toBeGreaterThanOrEqual(48);
	});

	it('excludes all offensive, violent, sexual, religious/political, and substance words', () => {
		const OFFENSIVE_WORD_BLOCKLIST: Record<string, readonly string[]> = {
			violence: [
				'arson', 'assault', 'attack', 'blitz', 'blood', 'bomb', 'bombay', 'brawl', 'bribe', 'brutal',
				'brute', 'bullet', 'burial', 'bury', 'cannon', 'cartel', 'casket', 'cheat', 'choke', 'coffin',
				'combat', 'conquer', 'convict', 'corpse', 'crime', 'crook', 'cruel', 'crypt', 'cudgel',
				'culprit', 'dagger', 'damage', 'deadly', 'death', 'deceit', 'deface', 'demise', 'die',
				'dirge', 'doom', 'drown', 'enemy', 'enmity', 'entomb', 'entrap', 'evil', 'explode', 'extort',
				'famine', 'fatal', 'felon', 'feud', 'filch', 'firearm', 'gang', 'gash', 'ghastly', 'ghoul',
				'gore', 'gouge', 'grave', 'graven', 'grudge', 'guilt', 'guilty', 'gun', 'gunner', 'hang',
				'harm', 'harpoon', 'hate', 'hater', 'heinous', 'heist', 'holster', 'homicide', 'horror',
				'hostage', 'hostile', 'hurt', 'impale', 'incise', 'incite', 'inflame', 'inflict', 'injure',
				'injury', 'inmate', 'inquest', 'invade', 'jail', 'jailer', 'jugular', 'kidnap', 'kill',
				'killer', 'knife', 'lash', 'lethal', 'libel', 'loot', 'looter', 'lurid', 'lynch', 'mace',
				'mafia', 'maim', 'malice', 'malign', 'mangle', 'maniac', 'martial', 'martyr', 'massacre',
				'maul', 'mayhem', 'menace', 'missile', 'mob', 'morbid', 'mortal', 'mourn', 'murder', 'musket',
				'mutiny', 'napalm', 'noose', 'nuclear', 'offend', 'orphan', 'outlaw', 'pain', 'painful',
				'pang', 'panic', 'penal', 'penalty', 'peril', 'perish', 'perjure', 'pilfer', 'pirate',
				'pistol', 'plunder', 'poach', 'poacher', 'poison', 'prey', 'prison', 'punch', 'punish',
				'purge', 'purloin', 'pyre', 'rage', 'raid', 'raider', 'rampage', 'rancor', 'ransack',
				'ransom', 'rapier', 'ravage', 'raze', 'razor', 'rend', 'revenge', 'rifle', 'riot', 'riotous',
				'rob', 'robber', 'rogue', 'ruffian', 'ruin', 'ruinous', 'rupture', 'ruthless', 'saber',
				'savage', 'scaffold', 'scald', 'scalp', 'scar', 'scathe', 'scythe', 'seize', 'sever',
				'shackle', 'shoot', 'shot', 'shrapnel', 'shroud', 'siege', 'skirmish', 'skull', 'slain',
				'slander', 'slap', 'slash', 'slaughter', 'slay', 'slayer', 'smack', 'smite', 'smuggle',
				'snatch', 'snipe', 'sniper', 'spear', 'spite', 'spiteful', 'stab', 'stalk', 'starve', 'steal',
				'stiletto', 'stole', 'stolen', 'strafe', 'strangle', 'strife', 'succumb', 'suffer', 'suicide',
				'swindle', 'sword', 'terrify', 'terror', 'theft', 'thief', 'thieve', 'thrash', 'threat',
				'throttle', 'thug', 'thwack', 'tomb', 'torment', 'torpedo', 'torture', 'toxic', 'toxin',
				'tragedy', 'traitor', 'trample', 'trauma', 'treason', 'trounce', 'tyrant', 'unarmed',
				'unrest', 'uranium', 'vampire', 'vandal', 'vanquish', 'venal', 'venom', 'vice', 'vicious',
				'victim', 'villain', 'violate', 'violent', 'war', 'warfare', 'warlike', 'warrior', 'waylay',
				'weapon', 'whack', 'whip', 'wicked', 'widow', 'wound', 'wrack', 'wraith', 'wrath', 'wreak',
				'wreck', 'writhe', 'zombie',
			],
			sexual: [
				'bosom', 'breast', 'butt', 'crotch', 'erect', 'erotic', 'fetish', 'flirt', 'fondle', 'geisha',
				'groin', 'grope', 'harem', 'harlot', 'horny', 'hump', 'incest', 'kama', 'kink', 'kinky',
				'leer', 'lewd', 'loin', 'lust', 'lusty', 'molest', 'naked', 'naughty', 'neuter', 'nude',
				'ogle', 'orgy', 'ovary', 'ovule', 'pander', 'pelvis', 'pervert', 'porn', 'prostitute', 'pubic',
				'rape', 'ravish', 'rump', 'satyr', 'screw', 'seduce', 'sensual', 'sex', 'sexual', 'shag',
				'smut', 'sordid', 'spank', 'sperm', 'spunk', 'spunky', 'strip', 'stud', 'sultry', 'tawdry',
				'tease', 'teaser', 'teat', 'thong', 'throb', 'torrid', 'undress', 'uterus', 'vamp', 'virgin',
				'virile', 'vulgar', 'wanton', 'whore',
			],
			slursAndInsults: [
				'bigot', 'bitch', 'bowel', 'colon', 'coward', 'crass', 'craven', 'crazy', 'creep', 'creepy',
				'crone', 'crude', 'cynic', 'deaf', 'demean', 'demon', 'devil', 'diaper', 'dike', 'dimwit',
				'dirty', 'disease', 'dork', 'dregs', 'drool', 'dumb', 'dummy', 'dumpy', 'dunce', 'dung',
				'dwarf', 'feces', 'fetid', 'fever', 'fiend', 'filth', 'filthy', 'flabby', 'fool', 'foul',
				'fraud', 'freak', 'frump', 'gawky', 'geezer', 'germ', 'greed', 'greedy', 'gross', 'grubby',
				'gypsy', 'hag', 'haggard', 'harass', 'hobo', 'idiot', 'ignorant', 'illness', 'imbecile',
				'inane', 'inbred', 'infect', 'infest', 'insane', 'insult', 'invalid', 'jeer', 'jerk',
				'jerky', 'knave', 'lackey', 'lame', 'leech', 'leper', 'liar', 'lice', 'loath', 'loathe',
				'loon', 'loony', 'loser', 'louse', 'lousy', 'lout', 'lunatic', 'madcap', 'madden', 'madman',
				'maggot', 'malady', 'manic', 'manure', 'measly', 'menial', 'midget', 'miser', 'misery',
				'misfit', 'mock', 'mockery', 'moron', 'muck', 'mucus', 'mumps', 'mutant', 'nasty', 'nausea',
				'nerd', 'nerdy', 'oaf', 'oafish', 'obese', 'odious', 'pansy', 'pariah', 'pauper', 'pest',
				'pester', 'phony', 'pigmy', 'pimple', 'plague', 'pollute', 'polyp', 'pompous', 'poo', 'poop',
				'prick', 'prissy', 'prude', 'punk', 'puny', 'pus', 'putrid', 'pygmy', 'quack', 'queasy',
				'queer', 'rabble', 'rabid', 'racist', 'rancid', 'rascal', 'rash', 'retard', 'retch', 'revile',
				'ridicule', 'rot', 'rotten', 'rude', 'rudely', 'saliva', 'scab', 'scam', 'scandal', 'scoff',
				'scold', 'scorn', 'scrawny', 'scrooge', 'scum', 'scurf', 'seizure', 'selfish', 'senile',
				'sepsis', 'serf', 'servile', 'sewer', 'shabby', 'shame', 'shirk', 'shoddy', 'shrew', 'sick',
				'sicken', 'sickly', 'slave', 'slaver', 'slavery', 'slob', 'slobber', 'sloth', 'sluggard',
				'slum', 'slur', 'smear', 'smelly', 'snafu', 'sneer', 'snicker', 'snide', 'snitch', 'snob',
				'snobby', 'snot', 'sob', 'sod', 'sore', 'sorely', 'spasm', 'spew', 'spit', 'spook',
				'squalid', 'squalor', 'squaw', 'sterile', 'stigma', 'stingy', 'stink', 'stunk', 'stooge',
				'stroke', 'stupid', 'suck', 'sucker', 'suckle', 'swarthy', 'swear', 'swine', 'symptom',
				'taint', 'tardy', 'taunt', 'tirade', 'toilet', 'tramp', 'trash', 'trashy', 'tumor', 'turd',
				'twerp', 'twit', 'ugly', 'ulcer', 'unclean', 'unwell', 'urchin', 'urine', 'vapid', 'vermin',
				'vile', 'vomit', 'waif', 'wart', 'welsh', 'wench', 'wimp', 'wimpy', 'wretch', 'yokel',
			],
			religionAndPolitics: [
				'allah', 'altar', 'amen', 'angel', 'atone', 'bible', 'bishop', 'bless', 'buddha', 'catholic',
				'chapel', 'cherub', 'christ', 'church', 'clergy', 'convent', 'coven', 'creed', 'cult', 'curse',
				'deacon', 'deity', 'deport', 'devout', 'dharma', 'divine', 'dogma', 'faith', 'fascist',
				'friar', 'god', 'godly', 'gospel', 'guru', 'heaven', 'hell', 'heresy', 'heretic', 'hindu',
				'holy', 'homily', 'hymn', 'hymnal', 'idol', 'incense', 'islam', 'jew', 'jihad', 'junta',
				'kaiser', 'karma', 'koran', 'liberal', 'lord', 'lordly', 'monk', 'mosque', 'muslim', 'nazi',
				'nun', 'nunnery', 'occult', 'oracle', 'ordain', 'padre', 'pagan', 'pagoda', 'papacy',
				'papal', 'parish', 'parson', 'pastor', 'penance', 'pew', 'piety', 'pious', 'pope', 'pray',
				'prayer', 'preach', 'priest', 'priory', 'profane', 'prophet', 'protest', 'psalm', 'pulpit',
				'rabbi', 'radical', 'rebel', 'rector', 'regime', 'relic', 'religion', 'repent', 'repress',
				'revolt', 'rite', 'ritual', 'rosary', 'sacred', 'saint', 'saintly', 'satan', 'savior',
				'schism', 'secede', 'sect', 'secular', 'senate', 'senator', 'seraph', 'sermon', 'shrine',
				'sin', 'sinful', 'soul', 'soulful', 'synod', 'temple', 'theism', 'theology', 'tithe', 'tory',
				'trump', 'ungodly', 'usurp', 'vesper', 'vestry', 'vicar', 'voodoo', 'vote', 'voter', 'whig',
				'witch', 'worship', 'yule', 'zeal', 'zealot', 'zealous',
			],
			drugsAndAlcohol: [
				'addict', 'alcohol', 'ale', 'beer', 'booze', 'bourbon', 'brandy', 'brew', 'cannabis', 'cigar',
				'cocaine', 'coke', 'crack', 'dope', 'dopey', 'drug', 'drunk', 'gin', 'hash', 'hemp', 'heroin',
				'hookah', 'joint', 'keg', 'lager', 'liquor', 'lsd', 'marijuana', 'meth', 'morphine',
				'narcotic', 'nicotine', 'opiate', 'opium', 'pill', 'pot', 'pub', 'rehab', 'rum', 'sake',
				'saloon', 'scotch', 'sherry', 'smoke', 'smoker', 'smoky', 'sniff', 'sniffle', 'snort', 'snuff',
				'sober', 'soberly', 'souse', 'stash', 'stout', 'stoutly', 'stupor', 'tavern', 'tequila',
				'tipple', 'tobacco', 'toke', 'vodka', 'weed', 'weedy', 'whisky', 'wine', 'winery', 'woozy',
			],
		};

		const blocked = new Set(Object.values(OFFENSIVE_WORD_BLOCKLIST).flat());
		const offending = WORD_LIST.filter((word) => blocked.has(word));
		expect(offending).toEqual([]);
	});
});
