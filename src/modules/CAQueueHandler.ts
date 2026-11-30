import { ActionRowBuilder, ApplicationCommandOptionType, ButtonBuilder, ButtonInteraction, ButtonStyle, ChatInputCommandInteraction, DiscordAPIError, EmbedBuilder, MessageFlags, TextChannel, User } from 'discord.js';
import Bot from '../Bot';
import { CAQueue, CAQueueType } from '../entity/CAQueue';
import { CABlacklist } from '../entity/CABlacklist';

type CommandOptionData = {
    name: string;
    type: ApplicationCommandOptionType;
    value?: string | number | boolean;
    options?: readonly CommandOptionData[];
};

export default class CAQueueHandler {
    static readonly legacyButtonId = 'caqueue:signup';

    static formatCommandOptions(options: readonly CommandOptionData[]): string {
        return options.map(option => {
            if (option.options) {
                return `${option.name} ${CAQueueHandler.formatCommandOptions(option.options)}`;
            }

            const value = option.type === ApplicationCommandOptionType.User
                ? `<@${option.value}>`
                : option.value;
            return `${option.name}: ${value}`;
        }).join(', ');
    }

    static async logInteraction(
        client: Bot,
        interaction: ChatInputCommandInteraction | ButtonInteraction,
        action: string,
        channelId: string = client.channelIds.calogs,
        details?: string,
    ) {
        try {
            const logChannel = await client.channels.fetch(channelId);
            if (!logChannel?.isSendable()) {
                throw new Error(`Configured log channel ${channelId} is not sendable.`);
            }

            await logChannel.send({
                content: `${action} by ${interaction.user.username} (<@${interaction.user.id}>)${details ? `. ${details}` : ''}`,
                allowedMentions: { parse: [] },
            });
        } catch (error) {
            client.logger.error({
                message: `Failed to send Combat Achievement interaction log to channel ${channelId}.`,
                handler: CAQueueHandler.name,
                error: error as Error,
            });
        }
    }

    static async logNextQueueUse(
        client: Bot,
        interaction: ChatInputCommandInteraction,
        nextUserId?: string,
    ) {
        const nextUser = nextUserId ? `<@${nextUserId}>` : 'no one';
        const action = `/${interaction.commandName} was used`;
        const details = `Person removed from the queue and pinged: ${nextUser}.`;
        const logs = [
            CAQueueHandler.logInteraction(client, interaction, action, client.channelIds.calogs, details),
        ];
        if (interaction.commandName.startsWith('next-')) {
            logs.push(CAQueueHandler.logInteraction(client, interaction, action, client.channelIds.nextlogs, details));
        }
        await Promise.all(logs);
    }

    static buttonId(queueType: CAQueueType) {
        return `caqueue:${queueType}:signup`;
    }

    static toggleButtonId(queueType: CAQueueType) {
        return `caqueue:${queueType}:toggle`;
    }

    static isQueueButton(id: string) {
        return id === CAQueueHandler.legacyButtonId || /^caqueue:(uo|4k|perf|gmtimer|other):signup$/.test(id);
    }

    static isQueueToggleButton(id: string) {
        return /^caqueue:(uo|4k|perf|gmtimer|other):toggle$/.test(id);
    }

    static createEmbed(queue: CAQueue) {
        const displayedSignups = queue.signups.slice(0, 100);
        const emptyQueueMessage = queue.enabled
            ? 'No one has joined the queue yet.'
            : CAQueueHandler.getClosedMessage(queue.queueType);
        const signups = displayedSignups.length
            ? displayedSignups.map((userId, index) => `${index + 1}. <@${userId}>`).join('\n')
            : emptyQueueMessage;
        const remainingSignups = queue.signups.length - displayedSignups.length;
        const queueName = CAQueueHandler.getQueueName(queue.queueType);

        return new EmbedBuilder()
            .setColor(0x2b2d31)
            .setTitle(`${queueName} Queue`)
            .setDescription(`**Status:** ${queue.enabled ? 'Open for sign ups' : 'Sign ups are currently closed'}\n**Queue (${queue.signups.length}):**\n${signups}${remainingSignups ? `\n...and ${remainingSignups} more.` : ''}`);
    }

    static createButtonRow(enabled: boolean, queueType: CAQueueType) {
        return new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
                .setCustomId(CAQueueHandler.buttonId(queueType))
                .setLabel(`Join/Leave ${CAQueueHandler.getQueueButtonName(queueType)} queue`)
                .setStyle(ButtonStyle.Primary)
                .setDisabled(!enabled),
            new ButtonBuilder()
                .setCustomId(CAQueueHandler.toggleButtonId(queueType))
                .setLabel(`${enabled ? 'Disable' : 'Enable'} ${CAQueueHandler.getQueueButtonName(queueType)} queue`)
                .setStyle(enabled ? ButtonStyle.Danger : ButtonStyle.Success),
        );
    }

    static async startQueue(client: Bot, interaction: ChatInputCommandInteraction, queueType: CAQueueType) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const guild = interaction.guild;
        if (!guild) {
            return interaction.editReply('This command can only be used in a server.');
        }

        const channelId = client.channelIds.casignup;
        if (!channelId) {
            return interaction.editReply('The CA signup channel is not configured for this server.');
        }

        const channel = await guild.channels.fetch(channelId);
        if (!(channel instanceof TextChannel)) {
            return interaction.editReply('The configured CA signup channel is not a text channel.');
        }

        const repository = client.dataSource.getRepository(CAQueue);
        let queue = await repository.findOneBy({ guildId: guild.id, queueType });
        if (queue?.enabled) {
            await CAQueueHandler.updateBoard(client, queue);
            return interaction.editReply(`The ${CAQueueHandler.getQueueName(queueType)} queue is already enabled.`);
        }

        if (queue) {
            queue.enabled = true;
            queue.channelId = channel.id;
            await CAQueueHandler.updateBoard(client, queue);
            await repository.save(queue);
        } else {
            queue = repository.create({
                guildId: guild.id,
                queueType,
                channelId: channel.id,
                messageId: null,
                signups: [],
                enabled: true,
            });
            const board = await channel.send({
                embeds: [CAQueueHandler.createEmbed(queue)],
                components: [CAQueueHandler.createButtonRow(true, queueType)],
                allowedMentions: { parse: [] },
            });
            queue.messageId = board.id;
            await repository.save(queue);
        }

        return interaction.editReply(`The ${CAQueueHandler.getQueueName(queueType)} queue is now enabled.`);
    }

    static async stopQueue(client: Bot, interaction: ChatInputCommandInteraction, queueType: CAQueueType) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const guild = interaction.guild;
        if (!guild) {
            return interaction.editReply('This command can only be used in a server.');
        }

        const repository = client.dataSource.getRepository(CAQueue);
        const queue = await repository.findOneBy({ guildId: guild.id, queueType });
        if (!queue) {
            return interaction.editReply(`The ${CAQueueHandler.getQueueName(queueType)} queue is not enabled.`);
        }

        await CAQueueHandler.deleteLastNotification(client, queue, interaction.channel);
        queue.enabled = false;
        queue.signups = [];
        await repository.save(queue);
        await CAQueueHandler.updateBoard(client, queue);

        return interaction.editReply(`The ${CAQueueHandler.getQueueName(queueType)} queue is now disabled and cleared.`);
    }

    static async wipeQueue(client: Bot, interaction: ChatInputCommandInteraction, queueType: CAQueueType) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const guild = interaction.guild;
        if (!guild) {
            return interaction.editReply('This command can only be used in a server.');
        }

        const repository = client.dataSource.getRepository(CAQueue);
        const queue = await repository.findOneBy({ guildId: guild.id, queueType });
        if (!queue) {
            return interaction.editReply(`There is no ${CAQueueHandler.getQueueName(queueType)} queue to clear.`);
        }

        queue.signups = [];
        await repository.save(queue);
        await CAQueueHandler.updateBoard(client, queue);

        return interaction.editReply(`The ${CAQueueHandler.getQueueName(queueType)} queue has been cleared.`);
    }

    static async manageQueue(
        client: Bot,
        interaction: ChatInputCommandInteraction,
        action: 'add' | 'remove' | 'move',
        queueType: CAQueueType,
        user: User,
        position?: number,
    ) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const guild = interaction.guild;
        if (!guild) {
            return interaction.editReply('This command can only be used in a server.');
        }

        const repository = client.dataSource.getRepository(CAQueue);
        const queue = await repository.findOneBy({ guildId: guild.id, queueType });
        const queueName = CAQueueHandler.getQueueName(queueType);
        if (!queue) {
            return interaction.editReply(`There is no ${queueName} queue to manage.`);
        }
        if (!queue.enabled) {
            return interaction.editReply(`The ${queueName} queue is closed.`);
        }

        const currentPosition = queue.signups.indexOf(user.id);
        if (action === 'add') {
            if (currentPosition !== -1) {
                return interaction.editReply(`<@${user.id}> is already in the ${queueName} queue.`);
            }

            const insertPosition = position ?? queue.signups.length + 1;
            if (insertPosition < 1 || insertPosition > queue.signups.length + 1) {
                return interaction.editReply(`Position must be between 1 and ${queue.signups.length + 1}.`);
            }
            queue.signups.splice(insertPosition - 1, 0, user.id);
        } else if (action === 'remove') {
            if (currentPosition === -1) {
                return interaction.editReply(`<@${user.id}> is not in the ${queueName} queue.`);
            }
            queue.signups.splice(currentPosition, 1);
        } else {
            if (currentPosition === -1) {
                return interaction.editReply(`<@${user.id}> is not in the ${queueName} queue.`);
            }
            if (!position || position < 1 || position > queue.signups.length) {
                return interaction.editReply(`Position must be between 1 and ${queue.signups.length}.`);
            }
            if (currentPosition === position - 1) {
                return interaction.editReply(`<@${user.id}> is already at position ${position}.`);
            }

            queue.signups.splice(currentPosition, 1);
            queue.signups.splice(position - 1, 0, user.id);
        }

        await repository.save(queue);
        await CAQueueHandler.updateBoard(client, queue);
        await CAQueueHandler.refreshNextNotification(client, queue, interaction.channel);

        const updatedPosition = queue.signups.indexOf(user.id) + 1;
        const result = action === 'remove'
            ? `Removed <@${user.id}> from the ${queueName} queue.`
            : `${action === 'add' ? 'Added' : 'Moved'} <@${user.id}> to position ${updatedPosition} in the ${queueName} queue.`;
        return interaction.editReply(result);
    }

    static async nextInQueue(client: Bot, interaction: ChatInputCommandInteraction, queueType: CAQueueType) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const guild = interaction.guild;
        if (!guild) {
            await CAQueueHandler.logNextQueueUse(client, interaction);
            return interaction.editReply('This command can only be used in a server.');
        }

        const repository = client.dataSource.getRepository(CAQueue);
        const queue = await repository.findOneBy({ guildId: guild.id, queueType });
        if (!queue) {
            await CAQueueHandler.logNextQueueUse(client, interaction);
            return interaction.editReply(`The ${CAQueueHandler.getQueueName(queueType)} queue is empty.`);
        }

        await CAQueueHandler.deleteLastNotification(client, queue, interaction.channel);
        if (queue.signups.length === 0) {
            await CAQueueHandler.logNextQueueUse(client, interaction);
            return interaction.editReply(`The ${CAQueueHandler.getQueueName(queueType)} queue is empty.`);
        }

        const calledUserId = queue.signups[0];
        const channel = interaction.channel;
        if (!channel || !channel.isSendable()) {
            await CAQueueHandler.logNextQueueUse(client, interaction, calledUserId);
            return interaction.editReply('This command must be used in a text channel to notify the next person.');
        }

        const removedUserId = queue.signups.shift();
        if (!removedUserId || !calledUserId) {
            return interaction.editReply(`The ${CAQueueHandler.getQueueName(queueType)} queue is empty.`);
        }
        await repository.save(queue);
        await CAQueueHandler.updateBoard(client, queue);

        const notification = await channel.send({
            content: `<@${calledUserId}>, you're up next for your ${CAQueueHandler.getQueueNotificationLabel(queueType)}. Please make sure you're ready to go.`,
            allowedMentions: { users: [calledUserId] },
        });
        queue.notificationChannelId = channel.id;
        queue.notificationMessageId = notification.id;
        await repository.save(queue);

        await CAQueueHandler.logNextQueueUse(client, interaction, calledUserId);
        const nextMessage = queue.signups.length > 0
            ? `Next in queue: <@${queue.signups[0]}>.`
            : 'There is no one left in the queue.';
        return interaction.editReply(`Removed <@${removedUserId}> from the ${CAQueueHandler.getQueueName(queueType)} queue and notified them. ${nextMessage}`);
    }

    private static async deleteLastNotification(
        client: Bot,
        queue: CAQueue,
        fallbackChannel: ChatInputCommandInteraction['channel'],
    ) {
        const trackedChannel = queue.notificationChannelId
            ? await client.channels.fetch(queue.notificationChannelId)
            : null;
        const channel = trackedChannel?.isTextBased()
            ? trackedChannel
            : fallbackChannel?.isTextBased()
                ? fallbackChannel
                : null;

        if (channel && queue.notificationMessageId && trackedChannel?.isTextBased()) {
            try {
                const message = await channel.messages.fetch(queue.notificationMessageId);
                await message.delete();
            } catch (error) {
                if (!(error instanceof DiscordAPIError) || error.code !== 10008) {
                    throw error;
                }
            }
        } else if (channel) {
            const messages = await channel.messages.fetch({ limit: 100 });
            const previousNotification = messages.find(message =>
                message.author.id === client.user?.id
                && message.mentions.users.size > 0
                && message.content.startsWith(`<@`)
                && message.content.includes(`, you're up next for your ${CAQueueHandler.getQueueNotificationLabel(queue.queueType)}.`),
            );
            if (previousNotification) {
                await previousNotification.delete();
            }
        }

        queue.notificationChannelId = null;
        queue.notificationMessageId = null;
        await client.dataSource.getRepository(CAQueue).save(queue);
    }

    private static async refreshNextNotification(
        client: Bot,
        queue: CAQueue,
        fallbackChannel: ChatInputCommandInteraction['channel'],
    ) {
        if (!queue.notificationChannelId && !queue.notificationMessageId) {
            return;
        }

        const trackedChannel = queue.notificationChannelId
            ? await client.channels.fetch(queue.notificationChannelId)
            : null;
        const notificationChannel = trackedChannel?.isSendable()
            ? trackedChannel
            : fallbackChannel?.isSendable()
                ? fallbackChannel
                : null;

        await CAQueueHandler.deleteLastNotification(client, queue, fallbackChannel);

        const nextUserId = queue.signups[0];
        if (!notificationChannel || !nextUserId) {
            return;
        }

        const notification = await notificationChannel.send({
            content: `<@${nextUserId}>, you're up next for your ${CAQueueHandler.getQueueNotificationLabel(queue.queueType)}. Please make sure you're ready to go.`,
            allowedMentions: { users: [nextUserId] },
        });
        queue.notificationChannelId = notificationChannel.id;
        queue.notificationMessageId = notification.id;
        await client.dataSource.getRepository(CAQueue).save(queue);
    }

    static async updateBoard(client: Bot, queue: CAQueue) {
        if (!queue.messageId) {
            throw new Error(`CA queue for guild ${queue.guildId} does not have a board message.`);
        }

        const channelId = client.channelIds.casignup;
        if (!channelId) {
            throw new Error('The CA signup channel is not configured.');
        }

        const guild = await client.guilds.fetch(queue.guildId);
        const channel = await guild.channels.fetch(channelId);
        if (!(channel instanceof TextChannel)) {
            throw new Error(`Configured CA signup channel ${channelId} is not a text channel in guild ${queue.guildId}.`);
        }
        queue.channelId = channel.id;

        try {
            const message = await channel.messages.fetch(queue.messageId);
            await message.edit({
                embeds: [CAQueueHandler.createEmbed(queue)],
                components: [CAQueueHandler.createButtonRow(queue.enabled, queue.queueType)],
                allowedMentions: { parse: [] },
            });
        } catch (error) {
            if (!(error instanceof DiscordAPIError) || error.code !== 10008) {
                throw error;
            }

            const replacement = await channel.send({
                embeds: [CAQueueHandler.createEmbed(queue)],
                components: [CAQueueHandler.createButtonRow(queue.enabled, queue.queueType)],
                allowedMentions: { parse: [] },
            });
            queue.messageId = replacement.id;
            await client.dataSource.getRepository(CAQueue).save(queue);
        }
    }

    static async handleSignup(client: Bot, id: string, interaction: ButtonInteraction<'cached'>) {
        const queueType = id === CAQueueHandler.legacyButtonId
            ? 'uo'
            : id.split(':')[1] as CAQueueType;
        const repository = client.dataSource.getRepository(CAQueue);
        const queue = await repository.findOneBy({ guildId: interaction.guildId, queueType });
        const queueName = CAQueueHandler.getQueueName(queueType);
        if (!queue || !queue.enabled) {
            return interaction.reply({
                content: `The ${queueName} queue is currently closed.`,
                flags: MessageFlags.Ephemeral,
            });
        }

        const signupIndex = queue.signups.indexOf(interaction.user.id);
        const joined = signupIndex === -1;
        if (joined) {
            const isBlacklisted = await client.dataSource.getRepository(CABlacklist).findOneBy({
                guildId: interaction.guildId,
                userId: interaction.user.id,
            });
            if (isBlacklisted) {
                return interaction.reply({
                    content: 'You are unable to join CA queues because you are blacklisted.',
                    flags: MessageFlags.Ephemeral,
                });
            }
            queue.signups.push(interaction.user.id);
        } else {
            queue.signups.splice(signupIndex, 1);
        }

        await repository.save(queue);
        await interaction.update({
            embeds: [CAQueueHandler.createEmbed(queue)],
            components: [CAQueueHandler.createButtonRow(queue.enabled, queueType)],
            allowedMentions: { parse: [] },
        });
        return interaction.followUp({
            content: joined
                ? `You joined the ${queueName} queue.`
                : `You left the ${queueName} queue.`,
            flags: MessageFlags.Ephemeral,
        });
    }

    static async toggleQueue(client: Bot, id: string, interaction: ButtonInteraction<'cached'>) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const hasPermission = await client.util.hasRolePermissions(client, ['cahelper', 'owner'], interaction);
        if (!hasPermission) {
            client.logger.log({
                message: `Attempted restricted permissions. { action: Toggle CA queue, user: ${interaction.user.username}, channel: ${interaction.channel} }`,
                handler: CAQueueHandler.name,
            }, true);
            return interaction.editReply('You do not have permissions to enable/disable the queue. This incident has been logged.');
        }

        const queueType = id.split(':')[1] as CAQueueType;
        const repository = client.dataSource.getRepository(CAQueue);
        const queue = await repository.findOneBy({ guildId: interaction.guildId, queueType });
        if (!queue) {
            return interaction.editReply('This queue is no longer available.');
        }

        queue.enabled = !queue.enabled;
        await repository.save(queue);
        await CAQueueHandler.updateBoard(client, queue);

        const action = queue.enabled ? 'enabled' : 'disabled';
        return interaction.editReply(`The ${CAQueueHandler.getQueueName(queueType)} queue is now ${action}.`);
    }

    private static getQueueButtonName(queueType: CAQueueType) {
        switch (queueType) {
            case 'uo':
                return 'UO';
            case '4k':
                return '4K';
            case 'perf':
                return 'Perfect';
            case 'gmtimer':
                return 'GM Timer';
            case 'other':
                return 'Other CA';
        }
    }

    private static getQueueNotificationLabel(queueType: CAQueueType) {
        switch (queueType) {
            case 'gmtimer':
                return 'GM timer';
            case 'other':
                return 'Other CA';
            default:
                return `${queueType.toUpperCase()} kill`;
        }
    }

    private static getQueueName(queueType: CAQueueType) {
        switch (queueType) {
            case 'uo':
                return 'Unorthodox';
            case '4k':
                return '4K';
            case 'perf':
                return 'Perfect';
            case 'gmtimer':
                return 'GM Timer';
            case 'other':
                return 'Other CA';
        }
    }

    private static getClosedMessage(queueType: CAQueueType) {
        switch (queueType) {
            case 'uo':
                return 'Unorthodox Combat Achievement is not currently being hosted';
            case '4k':
                return '4K Combat Achievement is not currently being hosted';
            case 'perf':
                return 'Perfect Combat Achievement is not currently being hosted';
            case 'gmtimer':
                return 'GM timer is not currently being hosted';
            case 'other':
                return 'Other CA is not currently being hosted';
        }
    }
}
