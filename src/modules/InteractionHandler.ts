import { Dirent, readdirSync } from 'fs';
import { EmbedBuilder, Collection, Interaction, MessageFlags } from 'discord.js';
import Bot from '../Bot';
import BotInteraction from '../types/BotInteraction';
import ButtonHandler from './ButtonHandler';
import StringSelectHandler from './StringSelectHandler';
import EventEmitter = require('events');
import TicketHandler from './TicketHandler';
import LeaderboardHandler from './LeaderboardHandler';
import HostHandler from './HostHandler';
import VouchHandler from './VouchHandler';
import ReportHandler from './ReportHandler';
import ScheduledTrialHandler from './ScheduledTrialHandler';
import CAQueueHandler from './CAQueueHandler';

export default interface InteractionHandler {
    client: Bot;
    commands: Collection<string, BotInteraction>;
    built: Boolean;
}

export default class InteractionHandler extends EventEmitter {
    constructor(client: Bot) {
        super();
        this.commands = new Collection();
        this.built = false;
        this.client = client;
        this.on('error', (error: unknown) => client.logger.error({ error }));
        this.client.on('interactionCreate', (interaction): Promise<any> => {
            return this.exec(interaction);
        });
    }

    /**
     * Builds the command collection by loading all interaction commands from the interactions directory
     */
    build() {
        if (this.built) return this;
        const dirs = readdirSync(`${this.client.location}/src/interactions`, { withFileTypes: true });
        const name = this.constructor.name;
        const commands = this.commands;
        const client = this.client;
        let cmds: Dirent[] = [];

        walk();

        async function walk() {
            if (!dirs.length) return;
            cmds = readdirSync(`${client.location}/src/interactions/${dirs[0].name}`, { withFileTypes: true }).filter((file) => file.name.endsWith('.ts'));
            await load(dirs[0].name);
            (dirs as Dirent[]).shift();
            walk();
        }

        async function load(dir: string) {
            if (!cmds.length) return;
            await actuallyLoad(dir, cmds[0]);
            (cmds as Dirent[]).shift();
            await load(dir);
        }

        async function actuallyLoad(dir: string, command: Dirent) {
            return new Promise(async (resolve) => {
                if (command.isFile()) {
                    const interaction = await import(`${client.location}/src/interactions/${dir}/${command.name}`);
                    const Command: BotInteraction = new interaction.default(client);
                    if (Command.enabled === false) {
                        client.logger.log({ message: `Command '${Command.name}' skipped (disabled)`, handler: name, uid: `(@${Command.uid})` }, true);
                        return resolve(!0);
                    }
                    commands.set(Command.name, Command);
                    client.logger.log({ message: `Command '${Command.name}' loaded`, handler: name, uid: `(@${Command.uid})` }, true);
                }
                resolve(!0);
            });
        }

        return this;
    }

    async exec(interaction: Interaction): Promise<any> {
        if (interaction.isButton()) {
            if (interaction.inCachedGuild()) {
                this.client.logger.log({
                    message: `[InteractionHandler] Routing guild button interaction "${interaction.customId}" to ButtonHandler`,
                    handler: this.constructor.name
                }, true);
                return new ButtonHandler(this.client, interaction.customId, interaction);
            }
            else if (interaction.customId.startsWith('ticket:download_transcript_')) {
                this.client.logger.log({
                    message: `[InteractionHandler] Routing DM transcript download button "${interaction.customId}" to ButtonHandler static method`,
                    handler: this.constructor.name
                }, true);
                const forumPostId = interaction.customId.substring('ticket:download_transcript_'.length);
                return TicketHandler.handleDMTranscriptDownload(this.client, interaction, forumPostId);
            }
        }

        if (interaction.isModalSubmit()) {
            if (interaction.customId.startsWith('ticket:') || interaction.customId.startsWith('ticket_')) {
                return new TicketHandler(this.client, interaction.customId, interaction);
            }

            if (interaction.customId.startsWith('leaderboard_')) {
                return new LeaderboardHandler(this.client, interaction.customId, interaction);
            }

            if (interaction.customId.startsWith('host_')) {
                return new HostHandler(this.client, interaction.customId, interaction);
            }

            if (interaction.customId.startsWith('vouch_')) {
                return new VouchHandler(this.client, interaction.customId, interaction);
            }
            if (interaction.customId.startsWith('schedtrial_')) {
                return new ScheduledTrialHandler(this.client, interaction.customId, interaction);
            }
            if (interaction.customId.startsWith('report_submitModal')) {
                return new ReportHandler(this.client, interaction.customId, interaction);
            }
            if (interaction.customId.startsWith('checkreportsModal')) {
            return new ReportHandler(this.client, interaction.customId, interaction);
            }
        }

        if (interaction.isAutocomplete()) {
            const command = this.commands.get(interaction.commandName);
            if (command && command.autocomplete) {
                return command.autocomplete(interaction);
            }
        }

        if (interaction.isChatInputCommand() || interaction.isContextMenuCommand()) {
            try {
                const command = this.commands.get(interaction.commandName);
                if (!command) return;

                if (interaction.isChatInputCommand() && command.permissions === 'CAHELPER') {
                    if (!['next-4k', 'next-uo', 'next-perf', 'next-gmtimer', 'next-other'].includes(command.name)) {
                        const options = CAQueueHandler.formatCommandOptions(interaction.options.data);
                        void CAQueueHandler.logInteraction(
                            this.client,
                            interaction,
                            `Ran /${command.name}${options ? ` ${options}` : ''}`,
                        );
                    }
                }

                switch (command.permissions) {
                    case 'BOT_OWNER':
                        if (interaction.isRepliable() && !this.client.util.config.owners.includes(interaction.user.id)) {
                            this.client.logger.log({
                                message: `Attempted restricted permissions. { command: ${command.name}, user: ${interaction.user.username}, channel: ${interaction.channel} }`,
                                handler: this.constructor.name,
                            }, true);
                            return await interaction.reply({ content: 'You do not have permissions to run this command. This incident has been logged.', flags: MessageFlags.Ephemeral });
                        }
                        break;
                    case 'OWNER':
                        if (!(await this.client.util.hasRolePermissions(this.client, ['owner'], interaction))) {
                            this.client.logger.log({
                                message: `Attempted restricted permissions. { command: ${command.name}, user: ${interaction.user.username}, channel: ${interaction.channel} }`,
                                handler: this.constructor.name,
                            }, true);
                            return await interaction.reply({ content: 'You do not have permissions to run this command. This incident has been logged.', flags: MessageFlags.Ephemeral });
                        }
                    case 'ADMIN':
                        if (!(await this.client.util.hasRolePermissions(this.client, ['admin', 'owner'], interaction))) {
                            this.client.logger.log({
                                message: `Attempted restricted permissions. { command: ${command.name}, user: ${interaction.user.username}, channel: ${interaction.channel} }`,
                                handler: this.constructor.name,
                            }, true);
                            return await interaction.reply({ content: 'You do not have permissions to run this command. This incident has been logged.', flags: MessageFlags.Ephemeral });
                        }
                        break;
                    case 'MOD':
                        if (!(await this.client.util.hasRolePermissions(this.client, ['mod', 'admin', 'owner'], interaction))) {
                            this.client.logger.log({
                                message: `Attempted restricted permissions. { command: ${command.name}, user: ${interaction.user.username}, channel: ${interaction.channel} }`,
                                handler: this.constructor.name,
                            }, true);
                            return await interaction.reply({ content: 'You do not have permissions to run this command. This incident has been logged.', flags: MessageFlags.Ephemeral });
                        }
                        break;
                    case 'CAHELPER':
                        if (!(await this.client.util.hasRolePermissions(this.client, ['cahelper', 'owner'], interaction))) {
                            this.client.logger.log({
                                message: `Attempted restricted permissions. { command: ${command.name}, user: ${interaction.user.username}, channel: ${interaction.channel} }`,
                                handler: this.constructor.name,
                            }, true);
                            return await interaction.reply({ content: 'You do not have permissions to run this command. This incident has been logged.', flags: MessageFlags.Ephemeral });
                        }
                        break;
                    case 'EDITOR':
                        if (!(await this.client.util.hasRolePermissions(this.client, ['editor', 'admin', 'owner'], interaction))) {
                            this.client.logger.log({
                                message: `Attempted restricted permissions. { command: ${command.name}, user: ${interaction.user.username}, channel: ${interaction.channel} }`,
                                handler: this.constructor.name,
                            }, true);
                            return await interaction.reply({ content: 'You do not have permissions to run this command. This incident has been logged.', flags: MessageFlags.Ephemeral });
                        }
                        break;
                    case 'TEACHER':
                        if (!(await this.client.util.hasRolePermissions(this.client, ['teacher', 'admin', 'owner'], interaction))) {
                            this.client.logger.log({
                                message: `Attempted restricted permissions. { command: ${command.name}, user: ${interaction.user.username}, channel: ${interaction.channel} }`,
                                handler: this.constructor.name,
                            }, true);
                            return await interaction.reply({ content: 'You do not have permissions to run this command. This incident has been logged.', flags: MessageFlags.Ephemeral });
                        }
                        break;
                    case 'LOREBOOK':
                        if (!(await this.client.util.hasRolePermissions(this.client, ['lorebook', 'teacher', 'admin', 'owner'], interaction))) {
                            this.client.logger.log({
                                message: `Attempted restricted permissions. { command: ${command.name}, user: ${interaction.user.username}, channel: ${interaction.channel} }`,
                                handler: this.constructor.name,
                            }, true);
                            return await interaction.reply({ content: 'You do not have permissions to run this command. This incident has been logged.', flags: MessageFlags.Ephemeral });
                        }
                        break;
                    case 'TRIAL_TEAM':
                        if (!(await this.client.util.hasRolePermissions(this.client, ['trialTeam', 'admin', 'owner'], interaction))) {
                            this.client.logger.log({
                                message: `Attempted restricted permissions. { command: ${command.name}, user: ${interaction.user.username}, channel: ${interaction.channel} }`,
                                handler: this.constructor.name,
                            }, true);
                            return await interaction.reply({ content: 'You do not have permissions to run this command. This incident has been logged.', flags: MessageFlags.Ephemeral });
                        }
                        break;
                    case 'TEACHER_LOREBOOK_TRIAL_TEAM':
                        if (!(await this.client.util.hasRolePermissions(this.client, ['teacher', 'lorebook', 'trialTeam', 'admin', 'owner'], interaction))) {
                            this.client.logger.log({
                                message: `Attempted restricted permissions. { command: ${command.name}, user: ${interaction.user.username}, channel: ${interaction.channel} }`,
                                handler: this.constructor.name,
                            }, true);
                            return await interaction.reply({ content: 'You do not have permissions to run this command. This incident has been logged.', flags: MessageFlags.Ephemeral });
                        }
                        break;
                    default:
                        break;
                }

                this.client.logger.log({
                    handler: this.constructor.name,
                    user: `${interaction.user.username} | ${interaction.user.id}`,
                    message: `Executing Command ${command.name}`,
                    uid: `(@${command.uid})`
                }, true);
                await command.run(interaction);
                this.client.commandsRun++;
            } catch (error: any) {
                const _error = error as Error;
                const errorEmbed = new EmbedBuilder()
                    .setColor(0xff99cc)
                    .setTitle('Something errored!')
                    .setDescription(`\`\`\`js\n ${_error.toString()}\`\`\``)
                    .setTimestamp()
                    .setFooter({ text: this.client.user?.username ?? '', iconURL: this.client.user?.displayAvatarURL() });
                this.client.logger.error({
                    handler: this.constructor.name,
                    message: 'Something errored!',
                    error: _error.stack,
                });
                interaction.editReply({ embeds: [errorEmbed] });
            }
        }

        if (interaction.isStringSelectMenu() && interaction.inCachedGuild()) {
            if (interaction.customId.startsWith('host_')) {
                return new HostHandler(this.client, interaction.customId, interaction);
            }

            if (interaction.customId.startsWith('schedtrial_')) {
                return new ScheduledTrialHandler(this.client, interaction.customId, interaction);
            }

            return new StringSelectHandler(this.client, interaction.customId, interaction);
        }

        if (interaction.isUserSelectMenu() && interaction.inCachedGuild()) {
            if (interaction.customId.startsWith('leaderboard_')) {
                return new LeaderboardHandler(this.client, interaction.customId, interaction);
            } else if (interaction.customId.startsWith('host_')) {
                return new HostHandler(this.client, interaction.customId, interaction);
            }
        }
    }
}
